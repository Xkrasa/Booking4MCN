import {
  Injectable,
  Inject,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { sql, and, eq, isNull } from 'drizzle-orm';
import { liveRoom, makeupRoom } from '@server/database/schema';
import type {
  BatchToggleMaintenanceBody,
  BatchToggleMaintenanceResponse,
  CreateRoomMaintenanceBody,
  MaintenanceBlock,
  MaintenanceBlocksResponse,
  MaintenanceRoomType,
  MaintenanceType,
  RoomMaintenanceItem,
  RoomMaintenanceListResponse,
  RoomMaintenanceMutationResponse,
} from '@shared/room-maintenance';
import {
  MAINTENANCE_TYPE_LABELS,
  clipMaintenanceBlockToDate,
  formatMaintenanceRange,
  isValidMaintenanceWindow,
  isValidMakeupArtistSlotId,
  maintenanceBlockOverlapsDay,
  mergeBatchMaintenanceItems,
  resolveMakeupArtistSlotId,
  resolveMakeupArtistSlotLabel,
  splitMaintenanceBlock,
} from '@shared/room-maintenance';
import type { SqlExecutor } from '@server/common/booking-lock';
import { getBookingDaySegments } from '@shared/time-interval';
import { getBeijingDateStr, isValidDateStr } from '@shared/booking-window';
import { MAKEUP_SLOT_MINUTES } from '@shared/makeup-booking';
import {
  DEBUG_SLOTS,
  DEBUG_SLOT_MINUTES,
  getDebugSlotName,
} from '@shared/debug-booking';
import {
  isActiveDebugTechnicianCode,
  resolveDebugTechnicianName,
} from '@server/common/staff-registry';
import {
  assertNoBookingConflictForBatch,
  assertNoBookingConflictForRange,
} from './maintenance-conflict-check';

const MAINTENANCE_TYPES: MaintenanceType[] = ['repair', 'cleaning', 'acoustic', 'reserved', 'closed', 'leave'];
const ROOM_TYPES: MaintenanceRoomType[] = ['live', 'makeup', 'artist', 'debug'];

/** room_maintenance 原始行（含联表房间名） */
interface MaintenanceRow {
  id: string;
  room_type: string;
  room_id: string;
  room_name: string | null;
  start_date: string;
  end_date: string;
  start_minute: number;
  end_minute: number;
  maintenance_type: string;
  reason: string;
  contact_person: string | null;
  status: string;
  created_by: string | null;
  created_at: Date;
}

/** 某调试师某日生效中的维保块（管理端开放档位时要定位到具体记录） */
export interface DebugPauseBlock {
  id: string;
  startDate: string;
  endDate: string;
  startMinute: number;
  endMinute: number;
  maintenanceType: MaintenanceType;
  reason: string;
  contactPerson: string | null;
}

/** 统一查询模板：联 live_room / makeup_room 取房间名（artist / debug 名称在 displayRoomName 解析） */
const SELECT_MAINTENANCE = sql`
  SELECT rm.id, rm.room_type, rm.room_id, rm.start_date, rm.end_date,
         rm.start_minute, rm.end_minute, rm.maintenance_type, rm.reason,
         rm.contact_person, rm.status, rm.created_by, rm.created_at,
         COALESCE(lr.name, mr.name) AS room_name
  FROM room_maintenance rm
  LEFT JOIN live_room lr ON rm.room_type = 'live' AND lr.id::text = rm.room_id::text
  LEFT JOIN makeup_room mr ON rm.room_type = 'makeup' AND mr.id::text = rm.room_id::text
`;

@Injectable()
export class RoomMaintenanceService {
  private readonly logger = new Logger(RoomMaintenanceService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  /** 管理端列表（含已结束记录，新创建在前；已过期记录按北京时间自动归档为 finished） */
  async listMaintenance(): Promise<RoomMaintenanceListResponse> {
    const today = getBeijingDateStr();
    const rows = (await this.db.execute(sql`
      ${SELECT_MAINTENANCE}
      ORDER BY (rm.status = 'active' AND rm.end_date >= ${today}) DESC, rm.created_at DESC
    `)) as unknown as MaintenanceRow[];
    const items = rows.map((r) => this.toItem(r, today));
    return { items };
  }

  /** 某日生效中的维保块（已按日三段式裁剪，日历 / 预约页展示与判定同源） */
  async getBlocksForDate(date: string): Promise<MaintenanceBlocksResponse> {
    if (!isValidDateStr(date ?? '')) {
      throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    const blocksByDate = await this.getBlocksForDates([date]);
    return { date, items: blocksByDate[date] ?? [] };
  }

  /**
   * 批量读取多个自然日的生效中维保块（单次区间 SQL，按日经 `clipMaintenanceBlockToDate` 裁剪）。
   * 供日历单日视图与管理端周排班网格复用，避免多处重写 SQL 与漏裁剪跨多日记录。
   */
  async getBlocksForDates(
    dates: string[],
  ): Promise<Record<string, MaintenanceBlock[]>> {
    const blocksByDate: Record<string, MaintenanceBlock[]> = {};
    for (const d of dates) blocksByDate[d] = [];
    if (dates.length === 0) return blocksByDate;

    const sortedDates = [...dates].sort();
    const minDate = sortedDates[0];
    const maxDate = sortedDates[sortedDates.length - 1];
    const rows = (await this.db.execute(sql`
      ${SELECT_MAINTENANCE}
      WHERE rm.status = 'active'
        AND rm.start_date <= ${maxDate}
        AND rm.end_date >= ${minDate}
      ORDER BY rm.room_type, rm.start_minute
    `)) as unknown as MaintenanceRow[];

    for (const r of rows) {
      const roomName = this.displayRoomName(r);
      for (const d of Object.keys(blocksByDate)) {
        const clipped = clipMaintenanceBlockToDate(
          {
            startDate: r.start_date,
            endDate: r.end_date,
            startMinute: r.start_minute,
            endMinute: r.end_minute,
          },
          d,
        );
        if (!clipped) continue;
        blocksByDate[d].push({
          id: r.id,
          roomType: r.room_type as MaintenanceRoomType,
          roomId: r.room_id,
          roomName,
          startMinute: clipped.startMinute,
          endMinute: clipped.endMinute,
          maintenanceType: r.maintenance_type as MaintenanceType,
          reason: r.reason,
          contactPerson: r.contact_person,
        });
      }
    }
    return blocksByDate;
  }

  /** 创建维保记录（管理员） */
  async createMaintenance(
    body: CreateRoomMaintenanceBody,
    userName = '',
  ): Promise<RoomMaintenanceMutationResponse> {
    const { roomType, roomId, startDate, endDate, startMinute, endMinute, maintenanceType, reason } = body;
    if (!ROOM_TYPES.includes(roomType)) {
      throw new BadRequestException('无效的房间类型');
    }
    if (!MAINTENANCE_TYPES.includes(maintenanceType)) {
      throw new BadRequestException('无效的维保类型');
    }
    if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) {
      throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    if (startDate > endDate) {
      throw new BadRequestException('开始日期不能晚于结束日期');
    }
    if (!isValidMaintenanceWindow(startMinute, endMinute)) {
      throw new BadRequestException('维保时段应为 0-1440 之间 5 分钟粒度的有效区间');
    }
    if (!reason?.trim()) {
      throw new BadRequestException('请填写维保原因');
    }
    await this.assertRoomExists(roomType, roomId);
    await assertNoBookingConflictForRange(this.db, {
      roomType,
      roomId,
      startDate,
      endDate,
      startMinute,
      endMinute,
    });

    await this.db.execute(sql`
      INSERT INTO room_maintenance
        (room_type, room_id, start_date, end_date, start_minute, end_minute,
         maintenance_type, reason, contact_person, status, created_by)
      VALUES
        (${roomType}, ${roomId}, ${startDate}, ${endDate}, ${startMinute}, ${endMinute},
         ${maintenanceType}, ${reason.trim()}, ${body.contactPerson?.trim() || null},
         'active', ${userName || null})
    `);
    this.logger.log(
      `[房间维保] ${userName} 创建 ${roomType} 房间 ${roomId} ${startDate}~${endDate} ${formatMaintenanceRange(startMinute, endMinute)}（${MAINTENANCE_TYPE_LABELS[maintenanceType]}：${reason.trim()}）`,
    );
    return { success: true, message: '维保记录已创建，该时段将不可预约' };
  }

  /** 结束维保（房间恢复可约） */
  async finishMaintenance(id: string): Promise<RoomMaintenanceMutationResponse> {
    const rows = (await this.db.execute(sql`
      UPDATE room_maintenance
      SET status = 'finished', updated_at = now()
      WHERE id = ${id} AND status = 'active'
      RETURNING id
    `)) as unknown as Array<{ id: string }>;
    if (rows.length === 0) {
      throw new NotFoundException('维保记录不存在或已结束');
    }
    return { success: true, message: '维保已结束，房间恢复可预约' };
  }

  /** 删除维保记录（误建时使用） */
  async deleteMaintenance(id: string): Promise<RoomMaintenanceMutationResponse> {
    const rows = (await this.db.execute(sql`
      DELETE FROM room_maintenance WHERE id = ${id} RETURNING id
    `)) as unknown as Array<{ id: string }>;
    if (rows.length === 0) {
      throw new NotFoundException('维保记录不存在');
    }
    return { success: true, message: '维保记录已删除' };
  }

  /**
   * 按目标日 `[startMinute, endMinute)` 精准放开维保/调休记录：
   * 若命中跨日或跨时段记录，则将原记录置为 finished，并按三段式裁剪出剩余未开放片段重新入库，
   * 避免「点开 1 小时却把整条跨日维保全部结束」的误伤。
   */
  async reopenSlotRange(
    roomType: MaintenanceRoomType,
    roomId: string,
    date: string,
    startMinute: number,
    endMinute: number,
  ): Promise<number> {
    if (!isValidDateStr(date ?? '')) {
      throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    if (!isValidMaintenanceWindow(startMinute, endMinute)) {
      throw new BadRequestException('开放时段必须是 0-1440 之间 5 分钟粒度的有效区间');
    }

    const rows = (await this.db.execute(sql`
      ${SELECT_MAINTENANCE}
      WHERE rm.room_type = ${roomType}
        AND rm.room_id::text = ${roomId}
        AND rm.status = 'active'
        AND rm.start_date <= ${date}
        AND rm.end_date >= ${date}
    `)) as unknown as MaintenanceRow[];

    let touched = 0;
    for (const row of rows) {
      const split = splitMaintenanceBlock(
        {
          startDate: row.start_date,
          endDate: row.end_date,
          startMinute: row.start_minute,
          endMinute: row.end_minute,
        },
        date,
        startMinute,
        endMinute,
      );
      if (!split.overlapped) continue;
      touched += 1;

      await this.db.execute(sql`
        UPDATE room_maintenance
        SET status = 'finished', updated_at = now()
        WHERE id = ${row.id} AND status = 'active'
      `);

      for (const seg of split.remainders) {
        await this.db.execute(sql`
          INSERT INTO room_maintenance
            (room_type, room_id, start_date, end_date, start_minute, end_minute,
             maintenance_type, reason, contact_person, status, created_by)
          VALUES
            (${row.room_type}, ${row.room_id}, ${seg.startDate}, ${seg.endDate},
             ${seg.startMinute}, ${seg.endMinute}, ${row.maintenance_type},
             ${row.reason}, ${row.contact_person ?? null}, 'active', ${row.created_by ?? null})
        `);
      }
    }
    return touched;
  }

  /**
   * 批量关闭 / 开放指定日期的多个对象×时段：
   * - 关闭前校验是否存在在册预约冲突（直播 / 妆造房间不允许直接覆盖已约时段）；
   * - 合并相邻/重叠分钟区间后写入，减少碎片记录；
   * - 开放时调用 `reopenSlotRange` 精准裁剪。
   */
  async batchToggle(
    body: BatchToggleMaintenanceBody,
    userName = '',
  ): Promise<BatchToggleMaintenanceResponse> {
    if (!isValidDateStr(body.date ?? '')) {
      throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    if (body.items.length === 0) {
      throw new BadRequestException('请至少选择一个时段');
    }

    for (const item of body.items) {
      if (!isValidMaintenanceWindow(item.startMinute, item.endMinute)) {
        throw new BadRequestException('时段区间无效（须为 0-1440 且 5 分钟粒度）');
      }
    }

    const merged = mergeBatchMaintenanceItems(body.items);

    if (body.action === 'open') {
      let reopened = 0;
      for (const item of merged) {
        const count = await this.reopenSlotRange(
          body.roomType,
          item.roomId,
          body.date,
          item.startMinute,
          item.endMinute,
        );
        if (count > 0) reopened += 1;
      }
      return {
        success: true,
        updatedCount: reopened,
        message: reopened > 0 ? '已恢复开放所选时段' : '所选时段已处于开放状态',
      };
    }

    const uniqueRoomIds = [...new Set(merged.map((i) => i.roomId))];
    for (const roomId of uniqueRoomIds) {
      await this.assertRoomExists(body.roomType, roomId);
    }

    await assertNoBookingConflictForBatch(this.db, body.roomType, body.date, merged);

    const existingMap = await this.getBlocksForDates([body.date]);
    const existingBlocks = (existingMap[body.date] ?? []).filter(
      (b) => b.roomType === body.roomType,
    );

    const maintenanceType: MaintenanceType =
      body.maintenanceType ??
      (body.roomType === 'artist'
        ? 'leave'
        : body.roomType === 'makeup'
          ? 'reserved'
          : 'closed');
    const reason =
      body.reason?.trim() ||
      (body.roomType === 'artist'
        ? '管理员批量调休'
        : body.roomType === 'makeup'
          ? '档位暂停（管理员）'
          : '管理员批量关闭');

    // 过滤已被既有记录完全覆盖的原子格，再合并写库
    const uncovered = body.items.filter(
      (item) =>
        !existingBlocks.some(
          (b) =>
            b.roomId === item.roomId &&
            b.startMinute <= item.startMinute &&
            b.endMinute >= item.endMinute,
        ),
    );
    const toInsert = mergeBatchMaintenanceItems(uncovered);

    for (const item of toInsert) {
      await this.db.execute(sql`
        INSERT INTO room_maintenance
          (room_type, room_id, start_date, end_date, start_minute, end_minute,
           maintenance_type, reason, contact_person, status, created_by)
        VALUES
          (${body.roomType}, ${item.roomId}, ${body.date}, ${body.date},
           ${item.startMinute}, ${item.endMinute}, ${maintenanceType},
           ${reason}, ${null}, 'active', ${userName || null})
      `);
    }

    return {
      success: true,
      updatedCount: toInsert.length,
      message: toInsert.length > 0 ? '已批量关闭所选时段' : '所选时段均已处于关闭状态',
    };
  }

  /**
   * 查询与直播时段重叠的首条维保记录（支持跨午夜拆段与锁内事务句柄 `executor`）。
   * 命中时返回裁剪到命中自然日后的时段与展示名；调用方按自身 HTTP 契约抛 400 或 409。
   */
  async findLiveHoursOverlap(
    roomId: string,
    bookingDate: string,
    startHour: number,
    endHour: number,
    executor?: SqlExecutor,
  ): Promise<{
    date: string;
    startMinute: number;
    endMinute: number;
    block: MaintenanceRow;
  } | null> {
    for (const seg of getBookingDaySegments(bookingDate, startHour, endHour)) {
      const block = await this.findOverlap(
        'live',
        roomId,
        seg.date,
        seg.startMinute,
        seg.endMinute,
        executor,
      );
      if (block) {
        const clipped = clipMaintenanceBlockToDate(
          {
            startDate: block.start_date,
            endDate: block.end_date,
            startMinute: block.start_minute,
            endMinute: block.end_minute,
          },
          seg.date,
        );
        return {
          date: seg.date,
          startMinute: clipped?.startMinute ?? block.start_minute,
          endMinute: clipped?.endMinute ?? block.end_minute,
          block,
        };
      }
    }
    return null;
  }

  /**
   * 直播预约时段维保校验（支持跨午夜拆段逐日判定与锁内事务句柄 `executor`）。
   * 命中维保抛出 BadRequestException，阻止预约创建。
   */
  async assertLiveHoursOpen(
    roomId: string,
    bookingDate: string,
    startHour: number,
    endHour: number,
    executor?: SqlExecutor,
  ): Promise<void> {
    const hit = await this.findLiveHoursOverlap(
      roomId,
      bookingDate,
      startHour,
      endHour,
      executor,
    );
    if (hit) {
      const { block } = hit;
      throw new BadRequestException(
        `${block.room_name ?? '该直播间'} ${hit.date} ${formatMaintenanceRange(hit.startMinute, hit.endMinute)} 处于维保（${MAINTENANCE_TYPE_LABELS[block.maintenance_type as MaintenanceType] ?? block.maintenance_type}：${block.reason}），该时段不可预约`,
      );
    }
  }

  /** 妆造档位维保校验：档位分钟区间与维保重叠则阻止预约 */
  async assertMakeupSlotOpen(
    roomId: string,
    bookingDate: string,
    slotIndex: number,
  ): Promise<void> {
    const range = MAKEUP_SLOT_MINUTES[slotIndex];
    if (!range) return; // 无效档位由上层校验拦截
    const block = await this.findOverlap('makeup', roomId, bookingDate, range.start, range.end);
    if (block) {
      throw new BadRequestException(
        `${block.room_name ?? '该化妆间'} ${bookingDate} 第${slotIndex}档（${formatMaintenanceRange(range.start, range.end)}）与维保重叠（${MAINTENANCE_TYPE_LABELS[block.maintenance_type as MaintenanceType] ?? block.maintenance_type}：${block.reason}），请更换档位或化妆间`,
      );
    }
  }

  /** 查询与 [startMinute, endMinute) 重叠的生效维保块（三段式跨多日精细比对 P2-2） */
  private async findOverlap(
    roomType: MaintenanceRoomType,
    roomId: string,
    date: string,
    startMinute: number,
    endMinute: number,
    executor: SqlExecutor = this.db,
  ): Promise<MaintenanceRow | null> {
    const rows = (await executor.execute(sql`
      ${SELECT_MAINTENANCE}
      WHERE rm.room_type = ${roomType}
        AND rm.room_id::text = ${roomId}
        AND rm.status = 'active'
        AND rm.start_date <= ${date}
        AND rm.end_date >= ${date}
    `)) as unknown as MaintenanceRow[];

    for (const m of rows) {
      const hit = maintenanceBlockOverlapsDay(
        {
          startDate: m.start_date,
          endDate: m.end_date,
          startMinute: m.start_minute,
          endMinute: m.end_minute,
        },
        date,
        startMinute,
        endMinute,
      );
      if (hit) {
        // 展示名在出口处统一补全，调用方拿到的报错文案可直接用于提示
        return { ...m, room_name: this.displayRoomName(m) };
      }
    }
    return null;
  }

  /** 化妆师锁定校验：化妆师在该日期该档位处于调休/锁定则阻止预约 */
  async assertMakeupArtistOpen(
    artistName: string,
    bookingDate: string,
    slotIndex: number,
  ): Promise<void> {
    const range = MAKEUP_SLOT_MINUTES[slotIndex];
    if (!range) return;
    const cleanArtist = artistName?.trim();
    if (!cleanArtist) return;
    const artistId = resolveMakeupArtistSlotId(cleanArtist);

    const block = await this.findOverlap('artist', artistId, bookingDate, range.start, range.end);
    if (block) {
      throw new BadRequestException(
        `${cleanArtist} 在 ${bookingDate} 第${slotIndex}档（${formatMaintenanceRange(range.start, range.end)}）已调休/暂停，不可预约，请选择其他妆造师`,
      );
    }
  }

  /** 调试档期暂停校验：档期分钟区间与生效暂停块重叠则阻止预约 */
  async assertDebugSlotOpen(
    technicianId: string,
    bookingDate: string,
    slotIndex: number,
  ): Promise<void> {
    const range = DEBUG_SLOT_MINUTES[slotIndex];
    if (!range) return; // 无效档位由上层校验拦截
    const block = await this.findOverlap(
      'debug',
      technicianId,
      bookingDate,
      range.start,
      range.end,
    );
    if (block) {
      const typeLabel =
        MAINTENANCE_TYPE_LABELS[block.maintenance_type as MaintenanceType] ??
        block.maintenance_type;
      throw new BadRequestException(
        `${block.room_name} ${bookingDate} ${getDebugSlotName(slotIndex)} 已被暂停（${typeLabel}：${block.reason}），请选择其它档期`,
      );
    }
  }

  /**
   * 某调试师某日被暂停的档位序号集合（档期网格展示用）。
   * 复用与 findOverlap 相同的三段式跨多日比对，避免两处口径分叉。
   */
  async listPausedDebugSlots(
    technicianId: string,
    date: string,
  ): Promise<number[]> {
    if (!isValidDateStr(date ?? '')) {
      throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    const rows = (await this.db.execute(sql`
      ${SELECT_MAINTENANCE}
      WHERE rm.room_type = 'debug'
        AND rm.room_id::text = ${technicianId}
        AND rm.status = 'active'
        AND rm.start_date <= ${date}
        AND rm.end_date >= ${date}
    `)) as unknown as MaintenanceRow[];

    const paused: number[] = [];
    for (const slot of DEBUG_SLOTS) {
      const range = DEBUG_SLOT_MINUTES[slot.index];
      if (!range) continue;
      const hit = rows.some((m) =>
        maintenanceBlockOverlapsDay(
          {
            startDate: m.start_date,
            endDate: m.end_date,
            startMinute: m.start_minute,
            endMinute: m.end_minute,
          },
          date,
          range.start,
          range.end,
        ),
      );
      if (hit) paused.push(slot.index);
    }
    return paused;
  }

  /**
   * 某调试师某日生效中的维保块（含日期区间与分钟区间）。
   *
   * 与 `listPausedDebugSlots` 同源同口径，只是它把记录本身也返回：
   * 管理端在「时段管控」里开放一个被暂停的档位时，需要知道该结束哪一条记录；
   * 若记录覆盖范围大于该档，调用方会拒绝并引导去「房间维保」处理。
   */
  async listDebugPauses(
    technicianId: string,
    date: string,
  ): Promise<DebugPauseBlock[]> {
    if (!isValidDateStr(date ?? '')) {
      throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    const rows = (await this.db.execute(sql`
      ${SELECT_MAINTENANCE}
      WHERE rm.room_type = 'debug'
        AND rm.room_id::text = ${technicianId}
        AND rm.status = 'active'
        AND rm.start_date <= ${date}
        AND rm.end_date >= ${date}
      ORDER BY rm.start_minute
    `)) as unknown as MaintenanceRow[];
    return rows.map((row) => ({
      id: row.id,
      startDate: row.start_date,
      endDate: row.end_date,
      startMinute: row.start_minute,
      endMinute: row.end_minute,
      maintenanceType: row.maintenance_type as MaintenanceType,
      reason: row.reason,
      contactPerson: row.contact_person,
    }));
  }

  /** 校验房间存在于对应房间表（artist 类型校验合法化妆师标识） */
  private async assertRoomExists(roomType: MaintenanceRoomType, roomId: string): Promise<void> {
    if (roomType === 'debug') {
      // 只接受**在岗**名册里的域内标识。历史实现还接受姓名，那是名册尚在代码里时的遗留；
      // 现在标识是稳定值（debug_a / uuid），按姓名放行会让「改个名字就能新建维保」成立。
      if (!isActiveDebugTechnicianCode(roomId)) {
        throw new BadRequestException('无效的调试师标识');
      }
      return;
    }
    if (roomType === 'artist') {
      if (!isValidMakeupArtistSlotId(roomId)) {
        throw new BadRequestException('无效的化妆师标识');
      }
      return;
    }
    const table = roomType === 'live' ? liveRoom : makeupRoom;
    // 只接受**启用中**的房间：给一个已停用的房间设维保没有意义（它已经不可被预约）。
    // 注意停用只影响「新建维保」，既有的历史维保记录仍按 id 读得到。
    const rows = await this.db
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.id, roomId), eq(table.active, true), isNull(table.deletedAt)))
      .limit(1);
    if (rows.length === 0) {
      throw new BadRequestException(roomType === 'live' ? '直播间不存在' : '化妆间不存在');
    }
  }

  /**
   * 维保块的展示名。
   * 调试师没有房间表，房间名由标识映射而来——与 SQL 里给「artist」写 CASE 同效，
   * 但映射源收敛到共享名册，避免姓名在多处重复。
   */
  private displayRoomName(row: MaintenanceRow): string {
    if (row.room_type === 'debug') {
      // 名册优先：**含已停用成员**，因此成员离册后历史维保仍显示姓名（不改写历史）。
      // 未命中时回退原文，兼容历史里直接把姓名写进 room_id 的行。
      return resolveDebugTechnicianName(row.room_id) ?? row.room_id;
    }
    if (row.room_type === 'artist') {
      return resolveMakeupArtistSlotLabel(row.room_id) ?? row.room_id;
    }
    return row.room_name ?? '未知房间';
  }

  private toItem(r: MaintenanceRow, today = getBeijingDateStr()): RoomMaintenanceItem {
    const expired = r.end_date < today;
    return {
      id: r.id,
      roomType: r.room_type as MaintenanceRoomType,
      roomId: r.room_id,
      roomName: this.displayRoomName(r),
      startDate: r.start_date,
      endDate: r.end_date,
      startMinute: r.start_minute,
      endMinute: r.end_minute,
      maintenanceType: r.maintenance_type as MaintenanceType,
      reason: r.reason,
      contactPerson: r.contact_person,
      status: r.status === 'finished' || expired ? 'finished' : 'active',
      createdAt: new Date(r.created_at).toISOString(),
    };
  }
}

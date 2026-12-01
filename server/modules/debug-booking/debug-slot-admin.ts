import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { and, eq, inArray } from 'drizzle-orm';
import { debugBooking } from '@server/database/schema';
import { ACTIVE_DEBUG_BOOKING_STATUSES } from '@shared/booking-status';
import { isValidDateStr } from '@shared/booking-window';
import {
  DEBUG_SLOT_MINUTES,
  DEBUG_SLOTS,
  isDebugWorkingDay,
  type AdminDebugSlotBoardResponse,
  type AdminDebugSlotCell,
  type AdminDebugSlotState,
  type AdminDebugTechnicianSlots,
  type BatchToggleDebugSlotsBody,
  type BatchToggleDebugSlotsResponse,
  type ToggleDebugSlotResponse,
} from '@shared/debug-booking';
import { listDebugRoster } from '@server/common/staff-registry';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import {
  addDebugSlotOpening,
  isDebugSlotOpened,
  listDebugSlotOpenings,
  removeDebugSlotOpening,
} from './debug-slot-opening';

/**
 * 管理端「时段管控 → 调试」：全量在职调试师 × 九档的状态与开关。
 *
 * 为什么不是复用档期板：档期板的行是「在岗 ∪ 有预约 ∪ 已加开」，
 * 休息日无人加开时一行都没有——管理员恰恰要在「什么都没有」的休息日把档位加开，
 * 所以这里必须**始终列出全部在职调试师**。
 */
export interface DebugSlotAdminDeps {
  db: PostgresJsDatabase;
  maintenance: RoomMaintenanceService;
}

interface ToggleActor {
  userId: string;
  userName: string;
}

function openingKey(technicianId: string, slotIndex: number): string {
  return `${technicianId}:${slotIndex}`;
}

function assertDateAndSlot(date: string, slotIndex: number): void {
  if (!isValidDateStr(date ?? '')) {
    throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
  }
  if (!DEBUG_SLOT_MINUTES[slotIndex]) {
    throw new BadRequestException('无效的调试档期');
  }
}

export async function getAdminDebugSlotBoard(
  deps: DebugSlotAdminDeps,
  date: string,
): Promise<AdminDebugSlotBoardResponse> {
  assertDateAndSlot(date, 1);
  const workingDay = isDebugWorkingDay(date);
  const roster = listDebugRoster();
  const openings = await listDebugSlotOpenings(deps.db, date);
  const openedSet = new Set(
    openings.map((item) => openingKey(item.technicianId, item.slotIndex)),
  );

  const bookedRows = await deps.db
    .select({
      technicianId: debugBooking.technicianId,
      slotIndex: debugBooking.slotIndex,
    })
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.bookingDate, date),
        inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
      ),
    );
  const bookedSet = new Set(
    bookedRows.map((row) => openingKey(row.technicianId, row.slotIndex)),
  );

  const technicians: AdminDebugTechnicianSlots[] = [];
  for (const technician of roster) {
    const paused = new Set(
      await deps.maintenance.listPausedDebugSlots(technician.id, date),
    );
    const slots: AdminDebugSlotCell[] = DEBUG_SLOTS.map((slot) => {
      const key = openingKey(technician.id, slot.index);
      let state: AdminDebugSlotState;
      if (bookedSet.has(key)) state = 'booked';
      else if (!workingDay && !openedSet.has(key)) state = 'closed';
      else if (paused.has(slot.index)) state = 'suspended';
      else state = 'open';
      return { slotIndex: slot.index, state };
    });
    technicians.push({
      technicianId: technician.id,
      technicianName: technician.name,
      slots,
    });
  }

  return { date, workingDay, technicians };
}

/**
 * 切换一个档位的开放状态。**动作由服务端决定**，前端只表达「点了一下」：
 *  - 工作日开放 → 写调休（暂停）；
 *  - 已暂停 → 结束该档的调休（恢复）；
 *  - 周末休息 → 写加开；
 *  - 周末已加开 → 删除加开（回到休息）。
 *
 * 已预约的档位一律拒绝：先把预约取消掉，再调排班，否则会出现「档期不开放却有预约」。
 */
export async function toggleAdminDebugSlot(
  deps: DebugSlotAdminDeps,
  input: { date: string; technicianId: string; slotIndex: number },
  actor: ToggleActor,
): Promise<ToggleDebugSlotResponse> {
  assertDateAndSlot(input.date, input.slotIndex);
  const roster = listDebugRoster();
  const technician = roster.find((item) => item.id === input.technicianId);
  if (!technician) {
    throw new BadRequestException('调试师不在职或不存在');
  }
  await assertNotBooked(deps, input);

  const range = DEBUG_SLOT_MINUTES[input.slotIndex];
  const paused = (
    await deps.maintenance.listPausedDebugSlots(technician.id, input.date)
  ).includes(input.slotIndex);
  const opened = await isDebugSlotOpened(
    deps.db,
    input.date,
    technician.id,
    input.slotIndex,
  );
  const workingDay = isDebugWorkingDay(input.date);

  if (!workingDay) {
    if (!opened) {
      // 周末休息格点一下 = 加开；若同时被跨日调休覆盖，顺带放开该日该档，确保加开后立即可约
      if (paused) {
        await deps.maintenance.reopenSlotRange(
          'debug',
          technician.id,
          input.date,
          range.start,
          range.end,
        );
      }
      await addDebugSlotOpening(
        deps.db,
        input.date,
        technician.id,
        input.slotIndex,
      );
      return { state: 'open', message: '已加开，该档期可预约' };
    }
    if (paused) {
      await deps.maintenance.reopenSlotRange(
        'debug',
        technician.id,
        input.date,
        range.start,
        range.end,
      );
      return { state: 'open', message: '已恢复可约' };
    }
    await removeDebugSlotOpening(
      deps.db,
      input.date,
      technician.id,
      input.slotIndex,
    );
    return { state: 'closed', message: '已取消加开，该档恢复休息' };
  }

  if (paused) {
    await deps.maintenance.reopenSlotRange(
      'debug',
      technician.id,
      input.date,
      range.start,
      range.end,
    );
    return { state: 'open', message: '已恢复可约' };
  }

  await deps.maintenance.createMaintenance(
    {
      roomType: 'debug',
      roomId: technician.id,
      startDate: input.date,
      endDate: input.date,
      startMinute: range.start,
      endMinute: range.end,
      maintenanceType: 'leave',
      reason: `管理员关闭调试档期（${actor.userName || actor.userId}）`,
    },
    actor.userName,
  );
  return { state: 'suspended', message: '已暂停该档期' };
}

async function assertNotBooked(
  deps: DebugSlotAdminDeps,
  input: { date: string; technicianId: string; slotIndex: number },
): Promise<void> {
  const rows = await deps.db
    .select({ id: debugBooking.id })
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.bookingDate, input.date),
        eq(debugBooking.technicianId, input.technicianId),
        eq(debugBooking.slotIndex, input.slotIndex),
        inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
      ),
    )
    .limit(1);
  if (rows.length > 0) {
    throw new BadRequestException(
      '该档期已被预约，请先在档期板取消预约后再调整',
    );
  }
}

/**
 * 批量开放 / 关闭多个调试师档位：
 * - 先校验不存在已预约档期，防止误覆盖有效预约；
 * - 工作日关闭写 `leave` 调休（已暂停的幂等跳过）、开放调用 `reopenSlotRange` 精准裁剪；
 * - 周末关闭删除加开记录、开放写入加开记录并清除重叠调休。
 */
export async function batchToggleAdminDebugSlots(
  deps: DebugSlotAdminDeps,
  input: BatchToggleDebugSlotsBody,
  actor: ToggleActor,
): Promise<BatchToggleDebugSlotsResponse> {
  if (!isValidDateStr(input.date ?? '')) {
    throw new BadRequestException('日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
  }
  if (input.items.length === 0) {
    throw new BadRequestException('请至少选择一个档位');
  }

  const roster = listDebugRoster();
  const rosterById = new Map(roster.map((item) => [item.id, item]));

  const dedupMap = new Map<string, { technicianId: string; slotIndex: number }>();
  for (const raw of input.items) {
    assertDateAndSlot(input.date, Number(raw.slotIndex));
    if (!rosterById.has(raw.technicianId)) {
      throw new BadRequestException('调试师不在职或不存在');
    }
    const key = openingKey(raw.technicianId, Number(raw.slotIndex));
    dedupMap.set(key, { technicianId: raw.technicianId, slotIndex: Number(raw.slotIndex) });
  }
  const items = Array.from(dedupMap.values());

  const bookedRows = await deps.db
    .select({
      technicianId: debugBooking.technicianId,
      slotIndex: debugBooking.slotIndex,
    })
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.bookingDate, input.date),
        inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
      ),
    );
  const bookedSet = new Set(
    bookedRows.map((row) => openingKey(row.technicianId, row.slotIndex)),
  );
  if (items.some((item) => bookedSet.has(openingKey(item.technicianId, item.slotIndex)))) {
    throw new BadRequestException(
      '所选档位包含已被预约的档期，请先在档期板取消预约后再批量调整',
    );
  }

  const workingDay = isDebugWorkingDay(input.date);
  let updatedCount = 0;

  if (!workingDay) {
    const openings = await listDebugSlotOpenings(deps.db, input.date);
    const openedSet = new Set(
      openings.map((item) => openingKey(item.technicianId, item.slotIndex)),
    );
    for (const item of items) {
      const key = openingKey(item.technicianId, item.slotIndex);
      const range = DEBUG_SLOT_MINUTES[item.slotIndex];
      if (input.action === 'open') {
        await deps.maintenance.reopenSlotRange(
          'debug',
          item.technicianId,
          input.date,
          range.start,
          range.end,
        );
        if (!openedSet.has(key)) {
          await addDebugSlotOpening(deps.db, input.date, item.technicianId, item.slotIndex);
          updatedCount += 1;
        }
      } else if (openedSet.has(key)) {
        await removeDebugSlotOpening(deps.db, input.date, item.technicianId, item.slotIndex);
        updatedCount += 1;
      }
    }
    return {
      updatedCount,
      message:
        input.action === 'open'
          ? `已批量加开 ${updatedCount} 个调试档位`
          : `已批量恢复 ${updatedCount} 个档位休息`,
    };
  }

  if (input.action === 'open') {
    for (const item of items) {
      const range = DEBUG_SLOT_MINUTES[item.slotIndex];
      const count = await deps.maintenance.reopenSlotRange(
        'debug',
        item.technicianId,
        input.date,
        range.start,
        range.end,
      );
      if (count > 0) updatedCount += 1;
    }
    return {
      updatedCount,
      message: updatedCount > 0 ? '已批量恢复所选调试档位开放' : '所选档位均已处于开放状态',
    };
  }

  const pausedByTech = new Map<string, Set<number>>();
  for (const techId of new Set(items.map((i) => i.technicianId))) {
    pausedByTech.set(
      techId,
      new Set(await deps.maintenance.listPausedDebugSlots(techId, input.date)),
    );
  }
  for (const item of items) {
    if (pausedByTech.get(item.technicianId)?.has(item.slotIndex)) continue;
    const range = DEBUG_SLOT_MINUTES[item.slotIndex];
    await deps.maintenance.createMaintenance(
      {
        roomType: 'debug',
        roomId: item.technicianId,
        startDate: input.date,
        endDate: input.date,
        startMinute: range.start,
        endMinute: range.end,
        maintenanceType: 'leave',
        reason: input.reason?.trim() || `管理员批量关闭调试档期（${actor.userName || actor.userId}）`,
      },
      actor.userName,
    );
    updatedCount += 1;
  }

  return {
    updatedCount,
    message: updatedCount > 0 ? `已批量暂停 ${updatedCount} 个调试档位` : '所选档位均已处于暂停状态',
  };
}

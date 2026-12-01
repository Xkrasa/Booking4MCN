import type { PostgresJsDatabase } from '@server/platform';
import {
  conflictLog,
  debugBooking,
  liveBooking,
  liveRoom,
  makeupBooking,
  makeupRoom,
  warehouseSyncState,
} from '@server/database/schema';
import { and, count, desc, eq, gte, lte, or, sql } from 'drizzle-orm';
import { durationHours } from '@shared/time-interval';
import { normalizeRoomName } from '@shared/room-name';
import {
  WAREHOUSE_SYNC_DATASETS,
  type WarehouseSyncDatasetInfo,
} from '@shared/streamer-score';
import { isConflictLogViewer } from '@server/common/roles';
import type {
  CancelLogDateBy,
  CancelLogDomainFilter,
  CancelLogItem,
  CancelLogListResponse,
  PendingApprovalItem,
  SyncInfoResponse,
} from '@shared/admin-schedule';
import type {
  BanLiftRecordItem,
  BanLiftRecordListResponse,
} from '@shared/ban-waiver';
import type { ConflictLog } from '@shared/api.interface';

/** scope_key 的中文范围标签（写入端：妆造 `count:N`；直播 `YYYY-MM:天数`，见 liveBanExemptionKey） */
export function formatBanScopeLabel(domain: string, scopeKey: string): string {
  if (domain === 'makeup') {
    const m = /^count:(\d+)$/.exec(scopeKey);
    return m ? `累计折算违约 ${m[1]} 分` : scopeKey;
  }
  const m = /^(\d{4}-\d{2}):(\d+)$/.exec(scopeKey);
  return m ? `${m[1]} 月阶梯封禁 ${m[2]} 天` : scopeKey;
}

/** 冲突日志分页查询（仅 admin 免过滤，普通用户按当事方/创建人过滤） */
export async function getConflictsQuery(
  db: PostgresJsDatabase,
  page: number,
  pageSize: number,
  requester?: { userId?: string; userName?: string; roles?: string[] },
): Promise<{ items: ConflictLog[]; total: number }> {
  const isPrivileged = isConflictLogViewer(requester);

  const filterCondition = isPrivileged
    ? undefined
    : or(
        requester?.userId ? eq(conflictLog.createdBy, requester.userId) : undefined,
        requester?.userName ? eq(conflictLog.partyAName, requester.userName) : undefined,
        requester?.userName ? eq(conflictLog.partyBName, requester.userName) : undefined,
        requester?.userName ? eq(conflictLog.winnerName, requester.userName) : undefined,
        requester?.userName ? eq(conflictLog.loserName, requester.userName) : undefined,
      );

  const offset = (page - 1) * pageSize;
  const rows = await db
    .select()
    .from(conflictLog)
    .where(filterCondition)
    .orderBy(desc(conflictLog.createdAt))
    .limit(pageSize)
    .offset(offset);

  const totalRows = await db
    .select({ count: count() })
    .from(conflictLog)
    .where(filterCondition);
  const total = Number(totalRows[0].count);

  const items: ConflictLog[] = rows.map((r: typeof rows[number]) => ({
    id: r.id,
    conflictType: r.conflictType as ConflictLog['conflictType'],
    roomName: r.roomName,
    bookingDate: r.bookingDate,
    timeSlot: r.timeSlot,
    partyAName: r.partyAName,
    partyAScore: r.partyAScore !== null ? Number(r.partyAScore) : null,
    partyBName: r.partyBName,
    partyBScore: r.partyBScore !== null ? Number(r.partyBScore) : null,
    winnerName: r.winnerName,
    loserName: r.loserName,
    relatedStreamerA: r.relatedStreamerA,
    relatedStreamerB: r.relatedStreamerB,
    createdAt: r.createdAt.toISOString(),
    createdBy: r.createdBy,
    updatedAt: r.updatedAt.toISOString(),
    updatedBy: r.updatedBy,
  }));

  return { items, total };
}

/** 待审批直播预约列表 */
export async function getPendingApprovalsQuery(
  db: PostgresJsDatabase,
): Promise<{ items: PendingApprovalItem[] }> {
  const rows = await db
    .select({
      id: liveBooking.id,
      streamerNickname: liveBooking.streamerNickname,
      roomName: liveRoom.name,
      bookingDate: liveBooking.bookingDate,
      startHour: liveBooking.startHour,
      endHour: liveBooking.endHour,
      operatorName: liveBooking.operatorName,
    })
    .from(liveBooking)
    .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
    .where(eq(liveBooking.status, 'pending_approval'))
    .orderBy(desc(liveBooking.createdAt));

  const items: PendingApprovalItem[] = rows.map((r: typeof rows[number]) => ({
    id: r.id,
    streamerNickname: r.streamerNickname,
    roomName: r.roomName ?? '未知',
    bookingDate: r.bookingDate,
    startHour: r.startHour,
    endHour: r.endHour,
    duration: durationHours(r.startHour, r.endHour),
    operatorName: r.operatorName,
  }));

  return { items };
}

/** 数仓数据集同步水位汇总 */
export async function getSyncInfoQuery(
  db: PostgresJsDatabase,
): Promise<SyncInfoResponse> {
  const rows = await db
    .select({
      id: warehouseSyncState.id,
      lastSyncAt: warehouseSyncState.lastSyncAt,
      lastStatus: warehouseSyncState.lastStatus,
      lastMessage: warehouseSyncState.lastMessage,
    })
    .from(warehouseSyncState);
  const stateById = new Map(rows.map((row) => [row.id, row]));
  const datasets: WarehouseSyncDatasetInfo[] = WAREHOUSE_SYNC_DATASETS.map(
    (dataset) => {
      const row = stateById.get(dataset);
      return {
        dataset,
        lastSyncTime: row?.lastSyncAt?.toISOString() ?? null,
        status:
          row?.lastStatus === 'success' || row?.lastStatus === 'failed'
            ? row.lastStatus
            : null,
        message: row?.lastMessage ?? null,
      };
    },
  );
  const syncTimes = datasets
    .map((item) => item.lastSyncTime)
    .filter((value): value is string => Boolean(value));
  return {
    lastSyncTime: syncTimes.length
      ? new Date(Math.max(...syncTimes.map((value) => Date.parse(value)))).toISOString()
      : null,
    datasets,
  };
}

/**
 * 取消记录（数据系统面板）：主源为业务表 cancel_reason 字段，
 * 覆盖用户取消、管理员强制取消、审批驳回（驳回写入「审批驳回」）；
 * 日期范围下推索引（live 走 idx_live_booking_status_date，
 * makeup 以 bookingDate 范围先行），内存合并后分页。
 */
export async function listCancelLogsQuery(
  db: PostgresJsDatabase,
  query: {
    startDate: string;
    endDate: string;
    page: number;
    pageSize: number;
    domain?: CancelLogDomainFilter;
    dateBy?: CancelLogDateBy;
    includeDebug?: boolean;
  },
): Promise<CancelLogListResponse> {
  const { startDate, endDate, page, pageSize } = query;
  const domainFilter: CancelLogDomainFilter = query.domain ?? 'all';
  const dateBy: CancelLogDateBy = query.dateBy ?? 'bookingDate';
  const wantLive = domainFilter === 'all' || domainFilter === 'live';
  const wantMakeup = domainFilter === 'all' || domainFilter === 'makeup';
  const wantDebug =
    domainFilter === 'debug' || (domainFilter === 'all' && Boolean(query.includeDebug));

  const startTs = new Date(`${startDate}T00:00:00+08:00`);
  const endTs = new Date(`${endDate}T23:59:59.999+08:00`);

  const livePromise = wantLive
    ? db
        .select({
          id: liveBooking.id,
          bookingDate: liveBooking.bookingDate,
          startHour: liveBooking.startHour,
          endHour: liveBooking.endHour,
          roomName: liveRoom.name,
          streamerNickname: liveBooking.streamerNickname,
          operatorName: liveBooking.operatorName,
          bookedBy: liveBooking.bookedBy,
          recordedAt: liveBooking.updatedAt,
          cancelReason: liveBooking.cancelReason,
        })
        .from(liveBooking)
        .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
        .where(
          and(
            eq(liveBooking.status, 'cancelled'),
            dateBy === 'cancelledAt'
              ? gte(liveBooking.updatedAt, startTs)
              : gte(liveBooking.bookingDate, startDate),
            dateBy === 'cancelledAt'
              ? lte(liveBooking.updatedAt, endTs)
              : lte(liveBooking.bookingDate, endDate),
          ),
        )
    : Promise.resolve([]);

  const makeupPromise = wantMakeup
    ? db
        .select({
          id: makeupBooking.id,
          bookingDate: makeupBooking.bookingDate,
          slotName: makeupBooking.slotName,
          artistName: makeupBooking.artistName,
          roomName: makeupRoom.name,
          associatedNickname: makeupBooking.associatedNickname,
          operatorName: makeupBooking.operatorName,
          bookedBy: makeupBooking.bookedBy,
          recordedAt: makeupBooking.updatedAt,
          cancelReason: makeupBooking.cancelReason,
        })
        .from(makeupBooking)
        .leftJoin(makeupRoom, eq(makeupBooking.roomId, makeupRoom.id))
        .where(
          and(
            eq(makeupBooking.status, 'cancelled'),
            dateBy === 'cancelledAt'
              ? gte(makeupBooking.updatedAt, startTs)
              : gte(makeupBooking.bookingDate, startDate),
            dateBy === 'cancelledAt'
              ? lte(makeupBooking.updatedAt, endTs)
              : lte(makeupBooking.bookingDate, endDate),
          ),
        )
    : Promise.resolve([]);

  const debugPromise = wantDebug
    ? db
        .select({
          id: debugBooking.id,
          bookingDate: debugBooking.bookingDate,
          slotName: debugBooking.slotName,
          technicianName: debugBooking.technicianName,
          streamerNickname: debugBooking.streamerNickname,
          operatorName: debugBooking.operatorName,
          bookedBy: debugBooking.bookedBy,
          recordedAt: debugBooking.updatedAt,
          cancelReason: debugBooking.cancelReason,
        })
        .from(debugBooking)
        .where(
          and(
            eq(debugBooking.status, 'cancelled'),
            dateBy === 'cancelledAt'
              ? gte(debugBooking.updatedAt, startTs)
              : gte(debugBooking.bookingDate, startDate),
            dateBy === 'cancelledAt'
              ? lte(debugBooking.updatedAt, endTs)
              : lte(debugBooking.bookingDate, endDate),
          ),
        )
    : Promise.resolve([]);

  const [liveRows, makeupRows, debugRows] = await Promise.all([
    livePromise,
    makeupPromise,
    debugPromise,
  ]);

  const toIso = (v: Date | string | null | undefined): string | null =>
    v ? (v instanceof Date ? v.toISOString() : String(v)) : null;

  const items: CancelLogItem[] = [
    ...liveRows.map((r) => ({
      id: r.id,
      domain: 'live' as const,
      date: r.bookingDate,
      slot: `${String(r.startHour).padStart(2, '0')}:00-${String(r.endHour).padStart(2, '0')}:00`,
      roomName: r.roomName ? normalizeRoomName(r.roomName) : '',
      streamerNickname: r.streamerNickname,
      operatorName: r.operatorName,
      bookedBy: r.bookedBy,
      recordedAt: toIso(r.recordedAt),
      cancelReason: r.cancelReason,
    })),
    ...makeupRows.map((r) => ({
      id: r.id,
      domain: 'makeup' as const,
      date: r.bookingDate,
      slot: r.slotName,
      roomName: r.roomName ? normalizeRoomName(r.roomName) : '',
      streamerNickname: r.associatedNickname ?? r.artistName,
      operatorName: r.operatorName,
      bookedBy: r.bookedBy,
      recordedAt: toIso(r.recordedAt),
      cancelReason: r.cancelReason,
    })),
    ...debugRows.map((r) => ({
      id: r.id,
      domain: 'debug' as const,
      date: r.bookingDate,
      slot: r.slotName,
      roomName: r.technicianName,
      streamerNickname: r.streamerNickname,
      operatorName: r.operatorName,
      bookedBy: r.bookedBy,
      recordedAt: toIso(r.recordedAt),
      cancelReason: r.cancelReason,
    })),
  ].sort((a, b) => {
    if (dateBy === 'cancelledAt') {
      const aTs = a.recordedAt ?? '';
      const bTs = b.recordedAt ?? '';
      if (aTs !== bTs) return aTs < bTs ? 1 : -1;
    }
    return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
  });

  const total = items.length;
  const offset = (page - 1) * pageSize;
  return {
    items: items.slice(offset, offset + pageSize),
    total,
    page,
    pageSize,
  };
}

/**
 * 解封与豁免记录（数据与系统管理面板）：整合三类来源——
 *  1) ban_lift_record 的整人解封（妆造折算分 / 直播自然月阶梯，kind = 'unban'）；
 *  2) makeup_attendance 考勤行上的单场豁免（kind = 'waive'）；
 *  3) attendance_log 考勤行上的单场豁免（kind = 'waive'）。
 * 与「违约记录永久保留」配套（#5）：解除动作的留痕（原因 / 聊天图 / 操作人）可追溯。
 */
export async function listBanLiftRecordsQuery(
  db: PostgresJsDatabase,
  domain?: string,
): Promise<BanLiftRecordListResponse> {
  const domFilter = domain === 'live' || domain === 'makeup' ? domain : undefined;

  // ⚠️ ban_lift_record 的时间列是审计列 `_created_at`（带下划线）；项目自建表
  // （makeup_attendance / makeup_streamer_ban 等）才叫 `created_at`——**逐表核对，勿类推**。
  // 2026-09-28 实测修复：写错列名时本端点直接 500。
  const liftRows = (await db.execute(sql`
    SELECT id, domain, sph_id, nickname, scope_key, lifted_by, reason, _created_at
    FROM ban_lift_record
    ${domFilter ? sql`WHERE domain = ${domFilter}` : sql``}
    ORDER BY _created_at DESC
    LIMIT 100
  `)) as unknown as Array<{
    id: string;
    domain: string;
    sph_id: string | null;
    nickname: string | null;
    scope_key: string;
    lifted_by: string | null;
    reason: string | null;
    _created_at: string | Date;
  }>;

  const makeupWaiveRows =
    domFilter === 'live'
      ? []
      : ((await db.execute(sql`
          SELECT a.booking_id, a.waived_by, a.waive_reason, a.waive_image_url, a.waived_at,
                 mb.booking_date, mb.slot_name,
                 mb.associated_nickname, mb.associated_sph_id
          FROM makeup_attendance a
          JOIN makeup_booking mb ON mb.id = a.booking_id
          WHERE a.waived_at IS NOT NULL
          ORDER BY a.waived_at DESC
          LIMIT 100
        `)) as unknown as Array<{
          booking_id: string;
          waived_by: string | null;
          waive_reason: string | null;
          waive_image_url: string | null;
          waived_at: string | Date;
          booking_date: string | Date;
          slot_name: string;
          associated_nickname: string | null;
          associated_sph_id: string | null;
        }>);

  const liveWaiveRows =
    domFilter === 'makeup'
      ? []
      : ((await db.execute(sql`
          SELECT al.booking_id, al.waived_by, al.waive_reason, al.waive_image_url, al.waived_at,
                 lb.booking_date, lb.start_hour, lb.end_hour,
                 lb.streamer_nickname, lb.streamer_sph_id
          FROM attendance_log al
          JOIN live_booking lb ON lb.id = al.booking_id
          WHERE al.waived_at IS NOT NULL
          ORDER BY al.waived_at DESC
          LIMIT 100
        `)) as unknown as Array<{
          booking_id: string;
          waived_by: string | null;
          waive_reason: string | null;
          waive_image_url: string | null;
          waived_at: string | Date;
          booking_date: string | Date;
          start_hour: number;
          end_hour: number;
          streamer_nickname: string | null;
          streamer_sph_id: string | null;
        }>);

  const toIso = (v: string | Date | null | undefined): string =>
    v ? new Date(v).toISOString() : '';

  const items: BanLiftRecordItem[] = [
    ...liftRows.map(
      (r): BanLiftRecordItem => ({
        id: r.id,
        domain: r.domain === 'live' ? 'live' : 'makeup',
        kind: 'unban',
        nickname: r.nickname ?? '',
        sphId: r.sph_id ?? '',
        scopeLabel: formatBanScopeLabel(r.domain, r.scope_key),
        reason: r.reason ?? '（未填写原因）',
        imageUrl: null,
        operatorName: r.lifted_by ?? '管理员',
        createdAt: toIso(r._created_at),
      }),
    ),
    ...makeupWaiveRows.map(
      (r): BanLiftRecordItem => ({
        id: `makeup-waive-${r.booking_id}`,
        domain: 'makeup',
        kind: 'waive',
        nickname: r.associated_nickname ?? '',
        sphId: r.associated_sph_id ?? '',
        scopeLabel: `${String(r.booking_date).slice(0, 10)} ${r.slot_name}`,
        reason: r.waive_reason ?? '（未填写原因）',
        imageUrl: r.waive_image_url,
        operatorName: r.waived_by ?? '管理员',
        createdAt: toIso(r.waived_at),
      }),
    ),
    ...liveWaiveRows.map(
      (r): BanLiftRecordItem => ({
        id: `live-waive-${r.booking_id}`,
        domain: 'live',
        kind: 'waive',
        nickname: r.streamer_nickname ?? '',
        sphId: r.streamer_sph_id ?? '',
        scopeLabel: `${String(r.booking_date).slice(0, 10)} ${String(r.start_hour).padStart(2, '0')}:00-${String(r.end_hour).padStart(2, '0')}:00`,
        reason: r.waive_reason ?? '（未填写原因）',
        imageUrl: r.waive_image_url,
        operatorName: r.waived_by ?? '管理员',
        createdAt: toIso(r.waived_at),
      }),
    ),
  ]
    .sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
    )
    .slice(0, 100);

  return { items };
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { and, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { debugBooking, debugOperatorBan } from '@server/database/schema';
import { getBeijingDateStr } from '@shared/booking-window';
import { ACTIVE_DEBUG_BOOKING_STATUSES } from '@shared/booking-status';
import {
  DEBUG_BAN_THRESHOLD_TIERS,
  DEBUG_BAN_TIER_DAYS,
  DEBUG_BAN_TIER_LABELS,
  getDebugBanUntilMs,
  isDebugBanActive,
  nextDebugBanThreshold,
  resolveDebugBanThreshold,
  type DebugAppealStatus,
  type DebugBanActionResponse,
  type DebugBanItem,
  type DebugBanListResponse,
  type DebugBanStatus,
  type DebugBanThreshold,
  type DebugBanTier,
  type MyDebugBanResponse,
} from '@shared/debug-booking';
import {
  AppealDebugBanDto,
  LiftDebugBanDto,
  ResolveDebugBanAppealDto,
} from '@server/dto/debug-booking.dto';
import { AuditService } from '@server/modules/audit/audit.service';
import { isAdminUserId } from '@server/common/admin-ids';

/** 封禁记录查询列（管理端列表与运营视角共用；触发场次来自左连接） */
const BAN_SELECT = {
  id: debugOperatorBan.id,
  operatorName: debugOperatorBan.operatorName,
  tier: debugOperatorBan.tier,
  threshold: debugOperatorBan.threshold,
  noShowCount: debugOperatorBan.noShowCount,
  status: debugOperatorBan.status,
  bannedAt: debugOperatorBan.bannedAt,
  liftedAt: debugOperatorBan.liftedAt,
  liftedBy: debugOperatorBan.liftedBy,
  liftReason: debugOperatorBan.liftReason,
  appealStatus: debugOperatorBan.appealStatus,
  appealReason: debugOperatorBan.appealReason,
  appealedAt: debugOperatorBan.appealedAt,
  triggerBookingId: debugBooking.id,
  triggerBookingDate: debugBooking.bookingDate,
  triggerSlotIndex: debugBooking.slotIndex,
  triggerSlotName: debugBooking.slotName,
  triggerStreamerNickname: debugBooking.streamerNickname,
} as const;

interface BanRow {
  id: string;
  operatorName: string;
  tier: string;
  threshold: number;
  noShowCount: number;
  status: string;
  bannedAt: Date;
  liftedAt: Date | null;
  liftedBy: string | null;
  liftReason: string | null;
  appealStatus: string;
  appealReason: string | null;
  appealedAt: Date | null;
  triggerBookingId: string | null;
  triggerBookingDate: string | null;
  triggerSlotIndex: number | null;
  triggerSlotName: string | null;
  triggerStreamerNickname: string | null;
}

/**
 * 爽约封禁与申诉。
 *
 * 从调试预约服务抽出：它管的是「运营的爽约累计与预约资格封禁」，
 * 与档期、履约、反馈三块正交，因此独立成模块，各自只因一个原因变化。
 *
 * 依赖方向**单向**：调试预约服务依赖本服务（创建时查封禁守卫、确认时做阶梯判定），
 * 本服务不反向依赖调试预约服务。
 */
@Injectable()
export class DebugBanService {
  private readonly logger = new Logger(DebugBanService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly auditService: AuditService,
  ) {}

  /**
   * 累计爽约次数：只数「未调试 + 归属主播未到场」的档期，**长期累计、不设清零时限**。
   *
   * 只统计非终态预约——被取消的档期不再是爽约（八(二) 的判定前提就是"未取消"）。
   * 迟到、调试师未到场、不可抗力、其他一律不计（与 `countsAsNoShow` 同一口径）。
   */
  private async countNoShows(operatorName: string): Promise<number> {
    if (!operatorName.trim()) return 0;
    const rows = await this.db
      .select({ id: debugBooking.id })
      .from(debugBooking)
      .where(
        and(
          eq(debugBooking.operatorName, operatorName),
          inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
          eq(debugBooking.verdict, 'undebugged'),
          eq(debugBooking.attribution, 'streamer_absent'),
        ),
      );
    return rows.length;
  }

  /**
   * 封禁阶梯触发：累计爽约**首次命中** 2／4／6 时新建一条封禁记录。
   *
   * - **每个阈值对同一运营只触发一次**：先查「该阈值是否已有记录」，未触发才写；
   *   并发下由唯一约束 `(operator_name, threshold)` 兜底，冲突即忽略（`.onConflictDoNothing()`）。
   * - 第 3 次、第 5 次命中的仍是**同一档**（`resolveDebugBanThreshold` 返回已触发过的阈值），
   *   因此不会重复封禁——这正是"阶梯"与"每次触底都重新封禁"的区别。
   * - 触发场次记为本次确认的预约，供管理端回溯"封禁记录及对应场次"。
   *
   * 说明：累计数**只会在调试确认时改变**（`confirmBooking`），因此触发点唯一且完备；
   * 取消一条爽约只会让计数下降，不需要补偿性触发。
   */
  async evaluateNoShowBan(
    operatorName: string,
    triggerBookingId?: string,
    actor?: { userId: string; userName?: string },
  ): Promise<{
    tier: DebugBanTier;
    threshold: DebugBanThreshold;
    noShowCount: number;
  } | null> {
    if (!operatorName.trim()) return null;

    const noShowCount = await this.countNoShows(operatorName);
    const threshold = resolveDebugBanThreshold(noShowCount);
    if (threshold === null) return null;

    const fired = await this.db
      .select({ id: debugOperatorBan.id })
      .from(debugOperatorBan)
      .where(
        and(
          eq(debugOperatorBan.operatorName, operatorName),
          eq(debugOperatorBan.threshold, threshold),
        ),
      )
      .limit(1);
    if (fired.length > 0) return null;

    const tier = DEBUG_BAN_THRESHOLD_TIERS[threshold];
    const inserted = await this.db
      .insert(debugOperatorBan)
      .values({
        operatorName,
        tier,
        threshold,
        noShowCount,
        triggerBookingId: triggerBookingId ?? null,
        status: 'active',
        appealStatus: 'none',
        bannedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({ id: debugOperatorBan.id });

    if (inserted.length === 0) {
      // 并发下已被抢先写入：本次不重复触发
      return null;
    }

    await this.auditService.record({
      bookingId: triggerBookingId ?? inserted[0].id,
      actorId: actor?.userId ?? 'system',
      actorName: actor?.userName,
      action: 'ban.create',
      afterState: { operatorName, tier, threshold, noShowCount },
      reason: `累计爽约 ${noShowCount} 次，触发${DEBUG_BAN_TIER_LABELS[tier]}`,
    });
    this.logger.warn(
      `[调试封禁] 运营 ${operatorName} 累计爽约 ${noShowCount} 次，触发${DEBUG_BAN_TIER_LABELS[tier]}`,
    );

    return { tier, threshold, noShowCount };
  }

  /** 管理端：全部封禁记录（含触发场次，含已解除与已到期） */
  async listBans(): Promise<DebugBanListResponse> {
    const nowMs = Date.now();
    const rows = await this.db
      .select(BAN_SELECT)
      .from(debugOperatorBan)
      .leftJoin(
        debugBooking,
        eq(debugOperatorBan.triggerBookingId, debugBooking.id),
      )
      .orderBy(desc(debugOperatorBan.bannedAt));

    const items = rows.map((row) => this.mapBanRow(row, nowMs));
    return { items, activeCount: items.filter((item) => item.active).length };
  }

  /** 运营视角：累计爽约、距下一档进度与本人封禁记录（申诉入口据此渲染） */
  async getMyBans(operatorName: string): Promise<MyDebugBanResponse> {
    const nowMs = Date.now();
    const rows = await this.db
      .select(BAN_SELECT)
      .from(debugOperatorBan)
      .leftJoin(
        debugBooking,
        eq(debugOperatorBan.triggerBookingId, debugBooking.id),
      )
      .where(eq(debugOperatorBan.operatorName, operatorName))
      .orderBy(desc(debugOperatorBan.bannedAt));

    const items = rows.map((row) => this.mapBanRow(row, nowMs));
    const strikeCount = await this.countNoShows(operatorName);
    const nextThreshold = nextDebugBanThreshold(strikeCount);

    return {
      strikeCount,
      nextThreshold,
      remainingToNext:
        nextThreshold === null ? null : nextThreshold - strikeCount,
      activeBan: this.pickActiveBan(items),
      items,
    };
  }

  /**
   * 运营提交申诉（文字）。
   *
   * ⚠️ 申诉**不改变累计爽约次数**——解除的是封禁记录，不是把爽约"抹掉"，
   * 因此解除后再次命中新阈值仍会新开一条封禁。
   * 被驳回后**允许再次申诉**（申诉是运营侧唯一的救济通道，封禁成本高
   * 且首次驳回往往只是说明不足）；已通过并解除的则无需重复申诉。
   */
  async submitAppeal(
    id: string,
    dto: AppealDebugBanDto,
    requester: { userId: string; userName: string },
  ): Promise<DebugBanActionResponse> {
    const reason = (dto.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException('请填写申诉说明');
    }

    const ban = await this.loadBan(id);

    // 只有被封禁的那个人能替他申诉（管理员走解除接口，不走申诉）
    if (!isAdminUserId(requester.userId)) {
      if (ban.operatorName !== (requester.userName ?? '').trim()) {
        throw new ForbiddenException('只能申诉本人的封禁记录');
      }
    }

    if (
      !isDebugBanActive({
        tier: ban.tier as DebugBanTier,
        status: ban.status,
        bannedAt: ban.bannedAt,
      })
    ) {
      throw new BadRequestException('该封禁已解除或已到期，无需申诉');
    }
    if (ban.appealStatus === 'pending') {
      throw new BadRequestException('申诉已提交，请等待管理员处理');
    }
    if (ban.appealStatus === 'approved') {
      throw new BadRequestException('该封禁的申诉已通过并解除，无需重复申诉');
    }

    const updated = await this.db
      .update(debugOperatorBan)
      .set({
        appealStatus: 'pending',
        appealReason: reason,
        appealedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: requester.userId,
      })
      .where(
        and(
          eq(debugOperatorBan.id, id),
          eq(debugOperatorBan.status, 'active'),
          or(
            isNull(debugOperatorBan.appealStatus),
            and(
              ne(debugOperatorBan.appealStatus, 'pending'),
              ne(debugOperatorBan.appealStatus, 'approved'),
            ),
          ),
        ),
      )
      .returning({ id: debugOperatorBan.id });

    if (updated.length === 0) {
      throw new ConflictException('封禁状态已变化，请刷新后重试');
    }

    return {
      id,
      status: 'active',
      appealStatus: 'pending',
      message: '申诉已提交，管理员核实后将解除对应封禁',
    };
  }

  /**
   * 管理员裁定申诉：通过 → 解除该条封禁（含永久档）；驳回 → 维持封禁。
   * 两种情况都**不改变累计爽约次数**。
   */
  async resolveAppeal(
    id: string,
    dto: ResolveDebugBanAppealDto,
    admin: { userId: string; userName: string },
  ): Promise<DebugBanActionResponse> {
    const ban = await this.loadBan(id);
    if (ban.appealStatus !== 'pending') {
      throw new BadRequestException('该封禁没有待处理的申诉');
    }

    const note = dto.reason?.trim() || '';
    const actorName = admin.userName || admin.userId;

    if (dto.approved) {
      const updated = await this.db
        .update(debugOperatorBan)
        .set({
          status: 'lifted',
          appealStatus: 'approved',
          liftedAt: new Date(),
          liftedBy: actorName,
          liftReason: note || '申诉通过，管理员解除',
          updatedAt: new Date(),
          updatedBy: admin.userId,
        })
        .where(
          and(
            eq(debugOperatorBan.id, id),
            eq(debugOperatorBan.appealStatus, 'pending'),
          ),
        )
        .returning({ id: debugOperatorBan.id });

      if (updated.length === 0) {
        throw new ConflictException('该申诉已被处理，请刷新后重试');
      }

      await this.auditService.record({
        bookingId: ban.triggerBookingId ?? id,
        actorId: admin.userId,
        actorName,
        action: 'ban.revoke',
        beforeState: { status: ban.status, appealStatus: 'pending' },
        afterState: { status: 'lifted', appealStatus: 'approved' },
        reason: note || '申诉通过，管理员解除封禁',
      });

      return {
        id,
        status: 'lifted',
        appealStatus: 'approved',
        message: '申诉已通过，该封禁已解除（累计爽约次数不变）',
      };
    }

    const updated = await this.db
      .update(debugOperatorBan)
      .set({
        appealStatus: 'rejected',
        updatedAt: new Date(),
        updatedBy: admin.userId,
      })
      .where(
        and(
          eq(debugOperatorBan.id, id),
          eq(debugOperatorBan.appealStatus, 'pending'),
        ),
      )
      .returning({ id: debugOperatorBan.id });

    if (updated.length === 0) {
      throw new ConflictException('该申诉已被处理，请刷新后重试');
    }

    await this.auditService.record({
      bookingId: ban.triggerBookingId ?? id,
      actorId: admin.userId,
      actorName,
      action: 'other',
      beforeState: { appealStatus: 'pending' },
      afterState: { appealStatus: 'rejected' },
      reason: note || '申诉驳回，维持封禁',
    });

    return {
      id,
      status: ban.status as DebugBanStatus,
      appealStatus: 'rejected',
      message: '申诉已驳回，封禁维持（累计爽约次数不变）',
    };
  }

  /**
   * 管理员解除封禁（永久档的**唯一**出口）。
   * 定时档到期会自行失效，本接口用于提前解除；对已到期的记录执行也不会改变任何判定。
   */
  async liftBan(
    id: string,
    dto: LiftDebugBanDto,
    admin: { userId: string; userName: string },
  ): Promise<DebugBanActionResponse> {
    const reason = (dto.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException('请填写解除原因');
    }

    const ban = await this.loadBan(id);
    if (ban.status !== 'active') {
      throw new BadRequestException('该封禁已解除，无需重复操作');
    }

    const actorName = admin.userName || admin.userId;
    const updated = await this.db
      .update(debugOperatorBan)
      .set({
        status: 'lifted',
        liftedAt: new Date(),
        liftedBy: actorName,
        liftReason: reason,
        updatedAt: new Date(),
        updatedBy: admin.userId,
      })
      .where(
        and(
          eq(debugOperatorBan.id, id),
          eq(debugOperatorBan.status, 'active'),
        ),
      )
      .returning({ id: debugOperatorBan.id });

    if (updated.length === 0) {
      throw new ConflictException('封禁状态已变化，请刷新后重试');
    }

    await this.auditService.record({
      bookingId: ban.triggerBookingId ?? id,
      actorId: admin.userId,
      actorName,
      action: 'ban.revoke',
      beforeState: { status: 'active' },
      afterState: { status: 'lifted' },
      reason,
    });

    return {
      id,
      status: 'lifted',
      appealStatus: ban.appealStatus as DebugAppealStatus,
      message: '封禁已解除（累计爽约次数不变）',
    };
  }

  /** 读取一条封禁记录（不存在则 404） */
  private async loadBan(id: string) {
    const rows = await this.db
      .select({
        id: debugOperatorBan.id,
        operatorName: debugOperatorBan.operatorName,
        tier: debugOperatorBan.tier,
        status: debugOperatorBan.status,
        bannedAt: debugOperatorBan.bannedAt,
        appealStatus: debugOperatorBan.appealStatus,
        triggerBookingId: debugOperatorBan.triggerBookingId,
      })
      .from(debugOperatorBan)
      .where(eq(debugOperatorBan.id, id))
      .limit(1);

    if (rows.length === 0) {
      throw new NotFoundException('封禁记录不存在');
    }
    return rows[0];
  }

  /** DB 行 → 出参：生效判定为纯派生（到期即 false），并带出触发场次 */
  private mapBanRow(row: BanRow, nowMs: number): DebugBanItem {
    const tier = row.tier as DebugBanTier;
    const untilMs = getDebugBanUntilMs({ tier, bannedAt: row.bannedAt });

    return {
      id: row.id,
      operatorName: row.operatorName,
      tier,
      threshold: row.threshold as DebugBanThreshold,
      noShowCount: row.noShowCount,
      status: row.status as DebugBanStatus,
      active: isDebugBanActive(
        { tier, status: row.status, bannedAt: row.bannedAt },
        nowMs,
      ),
      bannedAt: new Date(row.bannedAt).toISOString(),
      until: untilMs === null ? null : new Date(untilMs).toISOString(),
      liftedAt: row.liftedAt ? new Date(row.liftedAt).toISOString() : null,
      liftedBy: row.liftedBy,
      liftReason: row.liftReason,
      appealStatus: row.appealStatus as DebugAppealStatus,
      appealReason: row.appealReason,
      appealedAt: row.appealedAt ? new Date(row.appealedAt).toISOString() : null,
      triggerBooking:
        row.triggerBookingId && row.triggerBookingDate
          ? {
              id: row.triggerBookingId,
              bookingDate: row.triggerBookingDate,
              slotIndex: row.triggerSlotIndex ?? 0,
              slotName: row.triggerSlotName ?? '',
              streamerNickname: row.triggerStreamerNickname ?? '',
            }
          : null,
    };
  }

  /** 生效中的封禁里最重的一条：永久档优先，其次取最近起始的一条 */
  private pickActiveBan(items: DebugBanItem[]): DebugBanItem | null {
    const actives = items.filter((item) => item.active);
    if (actives.length === 0) return null;
    return actives.reduce((best, current) => {
      if (current.tier === 'permanent' && best.tier !== 'permanent') return current;
      if (best.tier === 'permanent') return best;
      return new Date(current.bannedAt).getTime() >
        new Date(best.bannedAt).getTime()
        ? current
        : best;
    });
  }

  /**
   * 爽约封禁：存在**生效中**的封禁记录时，禁止新建预约。
   * 生效判定是纯派生的（定时档按起始时间 + 期限算、到期自然失效），
   * 因此这里不需要任何"解封"动作参与。
   *
   * 公开方法：供调试预约服务的创建路径作为门禁调用。
   */
  async assertNotBanned(operatorName: string): Promise<void> {
    const rows = await this.db
      .select({
        tier: debugOperatorBan.tier,
        status: debugOperatorBan.status,
        bannedAt: debugOperatorBan.bannedAt,
      })
      .from(debugOperatorBan)
      .where(
        and(
          eq(debugOperatorBan.operatorName, operatorName),
          eq(debugOperatorBan.status, 'active'),
        ),
      );

    const nowMs = Date.now();
    let active: { tier: DebugBanTier; bannedAt: Date } | null = null;
    for (const row of rows) {
      const tier = row.tier as DebugBanTier;
      if (
        isDebugBanActive(
          { tier, status: row.status, bannedAt: row.bannedAt },
          nowMs,
        )
      ) {
        active = { tier, bannedAt: row.bannedAt };
        break;
      }
    }
    if (active) {
      throw new ForbiddenException(this.describeBan(active));
    }
  }

  /** 封禁提示文案（定时档给出解封日期，永久档提示可申诉） */
  private describeBan(ban: { tier: DebugBanTier; bannedAt: Date }): string {
    if (ban.tier === 'permanent') {
      return '您因累计爽约已被永久封禁调试预约资格，可提交申诉';
    }
    const days = DEBUG_BAN_TIER_DAYS[ban.tier] ?? 0;
    const until = new Date(ban.bannedAt.getTime() + days * 86400000);
    return `您因累计爽约被封禁调试预约资格至 ${getBeijingDateStr(until)}，可提交申诉`;
  }
}

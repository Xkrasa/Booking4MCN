import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { randomUUID } from 'crypto';
import { and, eq, isNull } from 'drizzle-orm';

import { staff, staffRole } from '@server/database/schema';
import { releaseDebugBookingsOfTechnician } from '@server/common/debug-booking-invalidation';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import {
  ASSIGNABLE_ROLES,
  ROLES_REQUIRING_DOMAIN_CODE,
  STAFF_STATUS_LABELS,
  type SetStaffRoleBody,
  type SetStaffStatusBody,
  type StaffListResponse,
  type StaffMemberView,
  type StaffMutationResponse,
  type StaffRoleView,
  type StaffStatus,
  type UpdateStaffBody,
} from '@shared/staff';
import { isUserRole, type UserRole } from '@shared/user-profile';
import { MAKEUP_ARTIST_OPTIONS } from '@shared/makeup-booking';
import {
  invalidArtistSlots,
  normalizeArtistSlots,
} from '@shared/artist-slot';
import { StaffRegistryService } from './staff-registry.service';

/**
 * 名册的管理端读写（人员增删改、角色增删改、停用即释放）。
 *
 * ## 两条硬规则
 *
 * 1. **不删除，只停用**。人、角色一律用启用位；历史预约与历史维保记录仍带着他们的
 *    域内标识，必须一直能解析出姓名。所以本服务**没有** delete。
 *    （见 `docs/adr/0010-people-and-resources-are-disabled-not-deleted.md`）
 * 2. **停用调试师 = 释放其名下未来的调试预约**。触发点挂在「`debug_technician`
 *    角色失效」上，而不是「人员停用」：管理员点「停用角色」与点「停用人员」都会让档期不再生成，
 *    因此两者都必须释放，否则留下看不见的孤儿预约。
 *    妆造师**不**释放：妆造预约的占用维度是「化妆间 × 档位」，不占用妆造师。
 *
 * ## 为什么释放先于状态翻转
 *
 * 释放失败时状态保持原样 → 人是「还在册」，与「预约还在」一致；反过来先翻转状态再释放，
 * 一旦释放失败就会留下「已离册但预约仍在」的半截状态，而那个状态正是本功能要消除的东西。
 */
@Injectable()
export class StaffAdminService {
  private readonly logger = new Logger(StaffAdminService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly auditService: AuditService,
    private readonly outboxService: OutboxService,
    private readonly registry: StaffRegistryService,
  ) {}

  /** 管理端列表（含已停用的人与角色），按「待分配优先、其次姓名」排序 */
  async listStaff(): Promise<StaffListResponse> {
    const staffRows = await this.db
      .select({
        id: staff.id,
        userId: staff.userId,
        name: staff.name,
        openId: staff.openId,
        artistSlots: staff.artistSlots,
        status: staff.status,
        reviewedAt: staff.reviewedAt,
        firstSeenAt: staff.firstSeenAt,
        lastSeenAt: staff.lastSeenAt,
      })
      .from(staff);

    const roleRows = await this.db
      .select({
        staffId: staffRole.staffId,
        role: staffRole.role,
        active: staffRole.active,
        domainCode: staffRole.domainCode,
        weekendRotation: staffRole.weekendRotation,
      })
      .from(staffRole);

    const byStaffId = new Map<string, StaffRoleView[]>();
    for (const row of roleRows) {
      if (!isUserRole(row.role)) continue;
      const list = byStaffId.get(row.staffId) ?? [];
      list.push({
        role: row.role,
        active: row.active,
        domainCode: row.domainCode,
        weekendRotation: row.weekendRotation,
      });
      byStaffId.set(row.staffId, list);
    }

    const items: StaffMemberView[] = staffRows.map((row) => ({
      id: row.id,
      userId: row.userId,
      name: row.name,
      openId: row.openId,
      artistSlots: row.artistSlots,
      status: row.status === 'disabled' ? 'disabled' : 'active',
      roles: byStaffId.get(row.id) ?? [],
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    }));

    items.sort((a, b) => {
      const pendingA = a.reviewedAt === null ? 0 : 1;
      const pendingB = b.reviewedAt === null ? 0 : 1;
      if (pendingA !== pendingB) return pendingA - pendingB;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });

    return {
      items,
      pendingCount: items.filter((item) => item.reviewedAt === null).length,
    };
  }

  /** 停用 / 恢复一个人 */
  async setStaffStatus(
    id: string,
    body: SetStaffStatusBody,
    actor: { userId: string; userName?: string },
  ): Promise<StaffMutationResponse> {
    const status: StaffStatus = body.status === 'disabled' ? 'disabled' : 'active';
    const current = await this.requireStaff(id);

    if (current.status === status) {
      return {
        id,
        message: `该人员已是「${STAFF_STATUS_LABELS[status]}」`,
        releasedBookingCount: 0,
      };
    }

    let releasedBookingCount = 0;
    if (status === 'disabled') {
      releasedBookingCount = await this.releaseForDebugRoles(id, actor, '调试师已停用');
    }

    // 方案 2A：停用人员时一并清空化妆台绑定，避免离岗账号残留工位归属
    const patch: {
      status: StaffStatus;
      artistSlots?: null;
      updatedAt: Date;
      updatedBy: string;
    } = {
      status,
      ...(status === 'disabled' ? { artistSlots: null } : {}),
      updatedAt: new Date(),
      updatedBy: actor.userId,
    };
    await this.db
      .update(staff)
      .set(patch)
      .where(eq(staff.id, id));

    const clearedArtistSlots = status === 'disabled' && Boolean(current.artistSlots);
    await this.finalizeMutation(id, actor, {
      action: 'staff.status.change',
      before: {
        status: current.status,
        ...(clearedArtistSlots ? { artistSlots: current.artistSlots } : {}),
      },
      after: {
        status,
        ...(clearedArtistSlots ? { artistSlots: null } : {}),
      },
      reason: releasedBookingCount > 0 ? `顺带释放未来调试预约 ${releasedBookingCount} 条` : undefined,
    });

    return {
      id,
      message:
        status === 'disabled'
          ? `已停用；顺带释放未来调试预约 ${releasedBookingCount} 条`
          : '已恢复在职',
      releasedBookingCount,
    };
  }

  /** 授予 / 停用某个角色（同时可改域内标识与轮值位） */
  async setStaffRole(
    id: string,
    body: SetStaffRoleBody,
    actor: { userId: string; userName?: string },
  ): Promise<StaffMutationResponse> {
    if (!ASSIGNABLE_ROLES.includes(body.role)) {
      throw new BadRequestException('该角色不可在此维护');
    }
    const current = await this.requireStaff(id);

    const existing = await this.findRoleRow(id, body.role);
    const active = body.active !== false;
    const weekendRotation =
      body.role === 'debug_technician'
        ? (body.weekendRotation ?? existing?.weekendRotation ?? false)
        : false;

    // 域内标识：显式给了就用；否则沿用旧值；仍为空且角色需要它时生成 uuid。
    // 老成员的标识沿用历史值（debug_a / debug_b），这正是历史预约无需迁移的原因。
    let domainCode = (body.domainCode ?? '').trim() || existing?.domainCode || null;
    if (active && !domainCode && ROLES_REQUIRING_DOMAIN_CODE.includes(body.role)) {
      domainCode = randomUUID();
    }
    // 释放必须发生在「角色从生效变为不生效」这一刻。判据用数据库现值，不用快照，
    // 避免快照滞后导致漏释放。
    const turningOffDebugRole =
      body.role === 'debug_technician' &&
      active === false &&
      existing?.active === true &&
      Boolean(existing.domainCode);

    let releasedBookingCount = 0;
    if (turningOffDebugRole && existing?.domainCode) {
      const released = await releaseDebugBookingsOfTechnician(this.releaseDeps(), {
        technicianId: existing.domainCode,
        reason: '调试师已离册',
        actor,
      });
      releasedBookingCount = released.length;
    }

    // 单语句 upsert 消除「先查后插」并发唯一键冲突竞态
    const now = new Date();
    await this.db
      .insert(staffRole)
      .values({
        staffId: id,
        role: body.role,
        active,
        domainCode: domainCode ?? null,
        weekendRotation,
        updatedAt: now,
        updatedBy: actor.userId,
      })
      .onConflictDoUpdate({
        target: [staffRole.staffId, staffRole.role],
        set: {
          active,
          domainCode: domainCode ?? null,
          weekendRotation,
          updatedAt: now,
          updatedBy: actor.userId,
        },
      });

    const clearedArtistSlots =
      body.role === 'makeup_artist' &&
      active === false &&
      Boolean(current.artistSlots);

    if (body.role === 'makeup_artist' && active === false) {
      await this.db
        .update(staff)
        .set({
          artistSlots: null,
          updatedAt: new Date(),
          updatedBy: actor.userId,
        })
        .where(eq(staff.id, id));
    }

    await this.finalizeMutation(id, actor, {
      action: 'staff.role.change',
      before: existing
        ? {
            active: existing.active,
            domainCode: existing.domainCode,
            weekendRotation: existing.weekendRotation,
            ...(clearedArtistSlots ? { artistSlots: current.artistSlots } : {}),
          }
        : clearedArtistSlots
          ? { artistSlots: current.artistSlots }
          : null,
      after: {
        role: body.role,
        active,
        domainCode,
        weekendRotation,
        ...(clearedArtistSlots ? { artistSlots: null } : {}),
      },
      reason:
        releasedBookingCount > 0 ? `顺带释放未来调试预约 ${releasedBookingCount} 条` : undefined,
    });

    return {
      id,
      message: active
        ? `已授予「${body.role}」角色${releasedBookingCount > 0 ? `；顺带释放未来调试预约 ${releasedBookingCount} 条` : ''}`
        : `已停用「${body.role}」角色${releasedBookingCount > 0 ? `；顺带释放未来调试预约 ${releasedBookingCount} 条` : ''}`,
      releasedBookingCount,
    };
  }

  /** 更新资料：`open_id` 用于通知投递，`artist_slots` 用于妆造工位归属 */
  async updateStaff(
    id: string,
    body: UpdateStaffBody,
    actor: { userId: string; userName?: string },
  ): Promise<StaffMutationResponse> {
    const current = await this.requireStaff(id);

    if (body.openId === undefined && body.artistSlots === undefined) {
      throw new BadRequestException('没有可更新的字段');
    }

    const patch: {
      openId?: string | null;
      artistSlots?: string | null;
      updatedAt: Date;
      updatedBy: string;
    } = { updatedAt: new Date(), updatedBy: actor.userId };
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};

    if (body.openId !== undefined) {
      const openId = (body.openId ?? '').trim() || null;
      patch.openId = openId;
      before.openId = current.openId;
      after.openId = openId;
    }

    if (body.artistSlots !== undefined) {
      const invalid = invalidArtistSlots(body.artistSlots);
      if (invalid.length > 0) {
        throw new BadRequestException(
          `不支持的妆造工位：${invalid.join('、')}（仅支持 ${MAKEUP_ARTIST_OPTIONS.join(' / ')}）`,
        );
      }
      // 工位归属只在「在职且妆造师角色生效」时成立，其余情况一律清空
      const role = await this.findRoleRow(id, 'makeup_artist');
      const canHold = Boolean(role?.active) && current.status === 'active';
      const artistSlots = canHold
        ? normalizeArtistSlots(body.artistSlots) || null
        : null;
      patch.artistSlots = artistSlots;
      before.artistSlots = current.artistSlots;
      after.artistSlots = artistSlots;
    }

    await this.db
      .update(staff)
      .set(patch)
      .where(eq(staff.id, id));

    await this.finalizeMutation(id, actor, {
      action: 'staff.update',
      before,
      after,
    });

    return { id, message: '已更新', releasedBookingCount: 0 };
  }

  /**
   * 标记「已由管理员处理过」——页面上的「待分配」判据（`reviewed_at`）。
   *
   * 单独开一个入口是为了让「确认保留默认 operator」这种**不改变任何数据**的决定也能被记录：
   * 否则那个人会永远挂在待分配列表里。
   */
  async markReviewed(
    id: string,
    actor: { userId: string; userName?: string },
  ): Promise<StaffMutationResponse> {
    await this.requireStaff(id);
    const applied = await this.finalizeMutation(id, actor, {
      mode: 'review',
      action: 'staff.update',
      before: { reviewedAt: null },
      after: { reviewedAt: 'now' },
      reason: '管理员确认该人员的角色分配',
    });

    if (!applied) {
      return { id, message: '该人员此前已被处理过', releasedBookingCount: 0 };
    }
    return { id, message: '已标记为已处理', releasedBookingCount: 0 };
  }

  // ---------------------------------------------------------------- 内部

  /**
   * 名册写操作统一收尾：审计 → 标记已处理 → `finally` 强制刷新内存快照。
   * 主写落库后任何后置步骤（例如 `applyReviewedAt`）异常都不允许跳过 `registry.refresh()`。
   */
  private async finalizeMutation(
    staffId: string,
    actor: { userId: string; userName?: string },
    input:
      | {
          mode?: 'mutation';
          action: 'staff.status.change' | 'staff.role.change' | 'staff.update';
          before: unknown;
          after: unknown;
          reason?: string;
        }
      | {
          mode: 'review';
          action: 'staff.update';
          before: unknown;
          after: unknown;
          reason?: string;
        },
  ): Promise<boolean> {
    try {
      if (input.mode === 'review') {
        const applied = await this.applyReviewedAt(staffId);
        if (applied) {
          await this.auditStaff(staffId, actor, input.action, {
            before: input.before,
            after: input.after,
            reason: input.reason,
          });
        }
        return applied;
      }
      await this.auditStaff(staffId, actor, input.action, {
        before: input.before,
        after: input.after,
        reason: input.reason,
      });
      await this.applyReviewedAt(staffId);
      return true;
    } finally {
      await this.registry.refresh();
    }
  }

  /**
   * 单条条件更新写入 `reviewed_at`（若尚未写过）。返回是否**本次**写入。
   * 条件带上 `IS NULL`：并发下第二次更新不会覆盖第一次的时间戳，也省去冗余前置 SELECT。
   */
  private async applyReviewedAt(id: string): Promise<boolean> {
    const updated = await this.db
      .update(staff)
      .set({ reviewedAt: new Date() })
      .where(and(eq(staff.id, id), isNull(staff.reviewedAt)))
      .returning({ id: staff.id });
    return updated.length > 0;
  }

  private releaseDeps() {
    return {
      db: this.db,
      auditService: this.auditService,
      outboxService: this.outboxService,
    };
  }

  private async requireStaff(id: string) {
    const rows = await this.db
      .select({
        id: staff.id,
        name: staff.name,
        status: staff.status,
        openId: staff.openId,
        artistSlots: staff.artistSlots,
        reviewedAt: staff.reviewedAt,
      })
      .from(staff)
      .where(eq(staff.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) throw new NotFoundException('人员不存在');
    return { ...row, status: row.status === 'disabled' ? 'disabled' : 'active' };
  }

  private async findRoleRow(staffId: string, role: UserRole) {
    const rows = await this.db
      .select({
        active: staffRole.active,
        domainCode: staffRole.domainCode,
        weekendRotation: staffRole.weekendRotation,
      })
      .from(staffRole)
      .where(and(eq(staffRole.staffId, staffId), eq(staffRole.role, role)))
      .limit(1);
    return rows[0] ?? null;
  }

  /** 停用某人时，逐个取出生效中的调试师标识用于释放 */
  private async debugDomainCodesOf(staffId: string): Promise<string[]> {
    const rows = await this.db
      .select({ domainCode: staffRole.domainCode })
      .from(staffRole)
      .where(
        and(
          eq(staffRole.staffId, staffId),
          eq(staffRole.role, 'debug_technician'),
          eq(staffRole.active, true),
        ),
      );
    return rows
      .map((row) => row.domainCode?.trim())
      .filter((code): code is string => Boolean(code));
  }

  private async releaseForDebugRoles(
    staffId: string,
    actor: { userId: string; userName?: string },
    reason: string,
  ): Promise<number> {
    const codes = await this.debugDomainCodesOf(staffId);
    let total = 0;
    for (const code of codes) {
      const released = await releaseDebugBookingsOfTechnician(this.releaseDeps(), {
        technicianId: code,
        reason,
        actor,
      });
      total += released.length;
    }
    return total;
  }

  private async auditStaff(
    staffId: string,
    actor: { userId: string; userName?: string },
    action: 'staff.status.change' | 'staff.role.change' | 'staff.update',
    input: { before: unknown; after: unknown; reason?: string },
  ): Promise<void> {
    // 复用既有审计表：它的 booking_id 列承载的是「被审计的实体 id」，名册变更放 staff.id
    // （见 audit.types.ts 的说明）。审计失败不得影响业务结果，AuditService 内部已做降级。
    await this.auditService.record({
      bookingId: staffId,
      actorId: actor.userId,
      actorName: actor.userName,
      action,
      beforeState: input.before,
      afterState: input.after,
      reason: input.reason,
    });
  }
}

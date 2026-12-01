import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { eq } from 'drizzle-orm';

import { staff, staffRole } from '@server/database/schema';
import {
  buildStaffRecords,
  isStaffSnapshotReady,
  listDebugRoster,
  replaceStaffSnapshot,
  resolveStaffByUserId,
} from '@server/common/staff-registry';

/**
 * 名册快照的加载与刷新。
 *
 * 快照本身是 `@server/common/staff-registry.ts` 里的**模块级单例**（那里的文件头解释了
 * 为什么不做成注入式），本 service 只负责三件事：
 *
 * 1. **启动加载**：应用起来时把 `staff` + `staff_role` 全量读进内存；
 * 2. **写时刷新**：管理端改完名册后调 `refresh()`，当前实例立即生效；
 * 3. **兜底重载**：每 60 秒重读一次，覆盖「多实例部署时其它实例改了名册」与
 *    「某次刷新失败」。这是保险而非主路径——单实例部署下它永远不会改变任何结果。
 *
 * 另外负责**登录自动登记**（`ensureRegistered`）：用户第一次出现在系统里时写入一条
 * `staff` 行与一条 `operator` 角色行。这是「管理员在页面上能看到待分配的人」的唯一来源，
 * 也是「角色挂在不可变的 userId 上」的起点。
 */
@Injectable()
export class StaffRegistryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StaffRegistryService.name);

  /** 兜底重载周期。多实例下角色变更最迟这么多毫秒后在其它实例生效 */
  private static readonly RELOAD_INTERVAL_MS = 60_000;

  private timer: ReturnType<typeof setInterval> | null = null;

  /** 正在进行的加载。并发调用共用同一次加载，避免启动期重复打库 */
  private loading: Promise<void> | null = null;

  /**
   * 本进程已确认登记过的 userId。
   *
   * 作用是把「登记」从**每个请求一次写**降为**每进程每人一次写**：只要名册里已经有了，
   * 或本进程写过一次，就再不做写操作。代价是 `last_seen_at` 在一个进程生命周期内只更新一次
   * ——可以接受（它是展示用的近似值，不是审计事实）。
   */
  private readonly registered = new Set<string>();

  constructor(@Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase) {}

  async onModuleInit(): Promise<void> {
    await this.load();
    this.warnIfRosterDark();
    this.timer = setInterval(() => {
      void this.load();
    }, StaffRegistryService.RELOAD_INTERVAL_MS);
    // 不要因为一个刷新定时器把进程吊住（测试与脚本里尤其重要）
    this.timer.unref?.();
  }

  /**
   * 启动自检：**调试师在岗名册为空**时告警。
   *
   * 这是「名册从代码搬进数据库」之后新出现的一种失败形态：代码常量时代，名册永远不为空；
   * 现在如果没人往 `staff_role` 里放调试师，功能会**静默失效**——不报错、只是没有档期、
   * 没人能执行调试确认。这和「触发器没在平台侧创建」是同一类问题（不报错也不生效），
   * 所以照同样的做法在启动时把它喊出来。
   */
  private warnIfRosterDark(): void {
    const roster = listDebugRoster();
    if (roster.length === 0) {
      this.logger.warn(
        '[名册] 调试师在岗名册为空：将不生成任何调试档期，也无人能执行调试确认。' +
          '请在管理端为调试师分配 debug_technician 角色并填写域内标识（历史值为 debug_a / debug_b）。',
      );
      return;
    }
    this.logger.log(
      `[名册] 调试师在岗名册：${roster
        .map((t) => `${t.name}(${t.id})`)
        .join('、')}`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * 重新加载快照。管理端的写路径应当在事务提交后调用它。
   *
   * 失败**不抛出**：调用方是管理端的一次写操作，名册刷新失败不该让它回滚
   * （写已经提交了，回滚反而制造不一致）。失败会打 error 日志，并由兜底重载重试。
   */
  async refresh(): Promise<void> {
    await this.load();
  }

  private async load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this.doLoad().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    try {
      const staffRows = await this.db
        .select({
          id: staff.id,
          userId: staff.userId,
          name: staff.name,
          openId: staff.openId,
          artistSlots: staff.artistSlots,
          status: staff.status,
          reviewedAt: staff.reviewedAt,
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

      replaceStaffSnapshot(buildStaffRecords(staffRows, roleRows));
      this.logger.log(
        `[名册] 已加载 ${staffRows.length} 人 / ${roleRows.length} 条角色`,
      );
    } catch (error) {
      // fail-closed：加载失败时**不清空**已有快照（若有），但绝不放行。
      // 首次加载失败时快照为 null，角色判定返回空——宁可短暂无人可用。
      this.logger.error(
        `[名册] 加载失败，角色判定维持${isStaffSnapshotReady() ? '上一份快照' : ' fail-closed（空）'}：${describeError(error)}`,
      );
    }
  }

  /**
   * 登录自动登记（幂等）。
   *
   * - 名册里已有这个人 → 直接返回，零写操作（绝大多数请求走这条路）；
   * - 没有 → 写一条 `staff`（`status='active'`、`reviewed_at` 留 NULL = 待分配）
   *   + 一条 `operator` 角色行，然后重载快照，使**本次响应就能拿到正确角色**。
   *
   * `ON CONFLICT DO NOTHING` + `staff.user_id` 的唯一索引共同保证并发首登不会产生两行。
   * 失败**不抛出**：一次数据库抖动不该让全员登不进来；失败会移除本进程的登记标记，
   * 下次请求自然重试。
   */
  async ensureRegistered(userId: string, userName: string): Promise<void> {
    const id = (userId ?? '').trim();
    if (!id) return;

    // 方案 3（首登零角色自愈）：仅当人已建档但在职、从未被管理员审阅（reviewedAt===null）
    // 且角色为空时，才允许进入恢复路径补写默认 operator；管理员已审阅过的零角色账号绝不恢复。
    const existing = resolveStaffByUserId(id);
    const needsDefaultRoleRecovery =
      Boolean(existing) &&
      existing!.status === 'active' &&
      existing!.reviewedAt === null &&
      existing!.roles.length === 0;

    if (this.registered.has(id) && !needsDefaultRoleRecovery) {
      return;
    }
    if (existing && !needsDefaultRoleRecovery) {
      this.registered.add(id);
      return;
    }

    const name = (userName ?? '').trim() || id;
    try {
      await this.db
        .insert(staff)
        .values({ userId: id, name })
        .onConflictDoNothing({ target: staff.userId });

      const rows = await this.db
        .select({ id: staff.id, reviewedAt: staff.reviewedAt })
        .from(staff)
        .where(eq(staff.userId, id))
        .limit(1);
      const staffRow = rows[0];
      if (!staffRow?.id) {
        this.logger.warn(`[名册] 登记 ${name}(${id}) 后未能取回主键，跳过默认角色写入`);
        return;
      }

      // 写前二次读库确认 reviewed_at 仍为空：防止在快照刷新窗口内误恢复刚被管理员清空的角色
      if (staffRow.reviewedAt === null) {
        await this.db
          .insert(staffRole)
          .values({ staffId: staffRow.id, role: 'operator', active: true })
          .onConflictDoNothing({
            target: [staffRole.staffId, staffRole.role],
          });
      }

      // 姓名是展示字段、可变：每次登记顺带跟随平台姓名（改名不会丢权限，因为键是 userId）
      await this.db
        .update(staff)
        .set({ name, lastSeenAt: new Date() })
        .where(eq(staff.userId, id));

      this.registered.add(id);
      await this.load();
      this.logger.log(`[名册] 新用户登记完成：${name}(${id}) → 默认角色 operator`);
    } catch (error) {
      this.logger.warn(
        `[名册] 登记 ${name}(${id}) 失败，下次请求会重试：${describeError(error)}`,
      );
    }
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

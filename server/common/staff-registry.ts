/**
 * 人员名册快照（进程内，**模块级单例**）。
 *
 * ## 为什么是模块级而不是 Nest 注入
 *
 * `resolveUserRoles`（`./roles.ts`）是被到处直接 `import` 的**同步纯函数**，不是注入的
 * service——它被 `buildUserProfile`、`isConflictLogViewer`（冲突日志可见性判定，在
 * 查询的同步映射里逐条调用）、`AdminOrArtistGuard` 等调用。把这些调用点全部改成异步会向上污染一大片，
 * 收益却只是「省一张几十行的内存表」。所以快照挂在模块作用域，读取保持同步；
 * 由 `StaffRegistryService`（`@server/modules/staff/staff-registry.service.ts`）负责
 * 启动加载、写时刷新与兜底重载。
 *
 * ## fail-closed
 *
 * 快照未就绪（启动中或加载失败）时，一切角色判定返回**空**——绝不 fail-open。
 * 这与 `AdminGuard`「白名单为空即锁死」的既有立场一致：宁可短暂无人可用，不可短暂人人可用。
 *
 * ## 为什么区分「在职」与「历史」
 *
 * 名册支持停用而不删除（`docs/adr/0010-people-and-resources-are-disabled-not-deleted.md`）。
 * 因此本模块同时提供两类读取：
 *
 * - **在岗集合**（`listDebugRoster` / `listActiveStaffByRole`）：只含在职成员，且角色行也启用。
 *   排班推导、暂停面板、页面选择器一律用它。
 * - **历史解析**（`resolveDebugTechnicianName`）：包含已停用成员。历史预约与历史维保记录
 *   仍带着他们的域内标识，展示时必须还能解析出姓名，否则历史就被改写了。
 */

import { Logger } from '@nestjs/common';

import { isUserRole, type UserRole } from '@shared/user-profile';
import type { DebugTechnician } from '@shared/debug-booking';

/** 名册中的一条角色记录 */
export interface StaffRoleRecord {
  role: UserRole;
  /** 角色本身是否启用。停用某个角色不影响这个人的其它角色 */
  active: boolean;
  /**
   * 域内标识（`debug_a` / `artist_a`…）。只有需要稳定标识的角色才有值；
   * 新成员用 uuid。历史 `debug_booking.technician_id` 依赖它才能被解析。
   */
  domainCode: string | null;
  /** 是否参与周六大小周轮值（仅 `debug_technician` 有意义） */
  weekendRotation: boolean;
}

/** 名册中的一个人 */
export interface StaffRecord {
  id: string;
  userId: string;
  name: string;
  openId: string | null;
  /** 本人负责的妆造工位名（逗号分隔）；空串表示不负责任何工位 */
  artistSlots: string;
  /** `active` = 在职；`disabled` = 已停用（不拥有角色，但姓名仍可解析） */
  status: 'active' | 'disabled';
  /** 管理员审阅时间；null 表示尚未被管理员处理（用于首登零角色自愈守卫） */
  reviewedAt: Date | null;
  roles: StaffRoleRecord[];
}

/** 从 `staff` 表读出的原始行（与 drizzle schema 的列一一对应） */
export interface StaffRowInput {
  id: string;
  userId: string;
  name: string;
  openId: string | null;
  artistSlots: string | null;
  status: string;
  reviewedAt?: Date | null;
}

/** 从 `staff_role` 表读出的原始行 */
export interface StaffRoleRowInput {
  staffId: string;
  role: string;
  active: boolean;
  domainCode: string | null;
  weekendRotation: boolean;
}

interface StaffSnapshot {
  loadedAt: number;
  records: StaffRecord[];
  byUserId: Map<string, StaffRecord>;
  /**
   * `role → domainCode → 记录`。用嵌套 Map 而不是 `${role}:${code}` 拼串，
   * 避免标识里出现分隔符时发生歧义（uuid 与 `debug_a` 目前都安全，但拼串是个隐式契约）。
   */
  byDomainCode: Map<UserRole, Map<string, StaffRecord>>;
}

let snapshot: StaffSnapshot | null = null;
let warnedNotReady = false;

/**
 * 把数据库行装配成名册记录。
 *
 * 抽成独立函数是为了让单测不必经过 Nest 容器或真实数据库：测试直接构造行、装配、替换快照即可。
 * 未知角色字符串（历史脏值 / 人为写入）被**丢弃**而不是当作合法角色——宁可少一个角色，
 * 不可把一个拼错的字符串带进鉴权。
 */
export function buildStaffRecords(
  staffRows: readonly StaffRowInput[],
  roleRows: readonly StaffRoleRowInput[],
): StaffRecord[] {
  const rolesByStaffId = new Map<string, StaffRoleRecord[]>();
  for (const row of roleRows) {
    if (!isUserRole(row.role)) continue;
    const list = rolesByStaffId.get(row.staffId);
    const record: StaffRoleRecord = {
      role: row.role,
      active: row.active,
      domainCode: row.domainCode?.trim() ? row.domainCode.trim() : null,
      weekendRotation: row.weekendRotation,
    };
    if (list) list.push(record);
    else rolesByStaffId.set(row.staffId, [record]);
  }

  return staffRows.map((row) => ({
    id: row.id,
    userId: row.userId.trim(),
    name: row.name,
    openId: row.openId?.trim() ? row.openId.trim() : null,
    artistSlots: row.artistSlots?.trim() ?? '',
    status: row.status === 'disabled' ? 'disabled' : 'active',
    reviewedAt: row.reviewedAt ?? null,
    roles: rolesByStaffId.get(row.id) ?? [],
  }));
}

/** 替换整个快照（加载完成后调用）。传入的记录会被索引三份视图 */
export function replaceStaffSnapshot(records: readonly StaffRecord[]): void {
  const byUserId = new Map<string, StaffRecord>();
  const byDomainCode = new Map<UserRole, Map<string, StaffRecord>>();

  for (const record of records) {
    if (!record.userId) continue;
    byUserId.set(record.userId, record);
    for (const role of record.roles) {
      if (!role.domainCode) continue;
      let bucket = byDomainCode.get(role.role);
      if (!bucket) {
        bucket = new Map<string, StaffRecord>();
        byDomainCode.set(role.role, bucket);
      }
      bucket.set(role.domainCode, record);
    }
  }

  snapshot = {
    loadedAt: Date.now(),
    records: [...records],
    byUserId,
    byDomainCode,
  };
  warnedNotReady = false;
}

/** 快照是否就绪（已成功加载过至少一次） */
export function isStaffSnapshotReady(): boolean {
  return snapshot !== null;
}

/** 快照载入时刻（毫秒）；未就绪返回 null。用于诊断与兜底重载判断 */
export function getStaffSnapshotLoadedAt(): number | null {
  return snapshot?.loadedAt ?? null;
}

/**
 * 清空快照。**仅供测试**在用例之间复位，业务代码不要调用
 * （业务侧的刷新应走 `StaffRegistryService.refresh()`）。
 */
export function resetStaffSnapshotForTests(): void {
  snapshot = null;
  warnedNotReady = false;
}

function warnNotReady(): void {
  if (warnedNotReady) return;
  warnedNotReady = true;
  // 只告警一次：快照未就绪期间每个请求都会走到这里，逐次打日志会把真正的告警淹掉
  new Logger('StaffRegistry').warn(
    '快照尚未就绪，角色判定按 fail-closed 返回空。' +
      '若持续出现，检查 staff / staff_role 是否已建表且 StaffRegistryService 加载成功。',
  );
}

/** 按平台 userId 取人；未收录返回 null */
export function resolveStaffByUserId(userId?: string): StaffRecord | null {
  const key = (userId ?? '').trim();
  if (!key) return null;
  if (!snapshot) {
    warnNotReady();
    return null;
  }
  return snapshot.byUserId.get(key) ?? null;
}

/**
 * 解析某人的**业务角色**（不含 `admin`——管理员由部署配置的 userId 白名单决定）。
 *
 * 停用规则：`staff.status === 'disabled'` → 一律空；单个角色 `active === false` → 该角色不计。
 * 两者是「停用这个人」与「停用他这个角色」的区别，语义不同但都必须不产生权限。
 */
export function resolveRolesByUserId(userId?: string): UserRole[] {
  const staff = resolveStaffByUserId(userId);
  if (!staff || staff.status !== 'active') return [];
  const roles: UserRole[] = [];
  for (const role of staff.roles) {
    if (!role.active) continue;
    if (!roles.includes(role.role)) roles.push(role.role);
  }
  return roles;
}

/** 取某人在某个角色上的域内标识（如 `debug_a`）；无此角色或未设标识时返回 null */
export function resolveRoleDomainCode(
  userId: string | undefined,
  role: UserRole,
): string | null {
  const staff = resolveStaffByUserId(userId);
  if (!staff || staff.status !== 'active') return null;
  const hit = staff.roles.find((item) => item.role === role && item.active);
  return hit?.domainCode ?? null;
}

/** 某个角色的**在岗**成员（在职 + 角色启用），按姓名升序 */
export function listActiveStaffByRole(role: UserRole): StaffRecord[] {
  if (!snapshot) {
    warnNotReady();
    return [];
  }
  return snapshot.records
    .filter(
      (record) =>
        record.status === 'active' &&
        record.roles.some((item) => item.role === role && item.active),
    )
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

/**
 * 调试师在岗名册（排班推导的输入），按 `domain_code` 升序。
 *
 * **顺序即推导顺序**：`resolveDebugOnDuty` 的周六轮值与档期网格行序都依赖它，
 * 所以这里必须给出确定性排序，且要与「锚点周由排序后第 0 位值班」的约定一致
 * （现有两位是 `debug_a` / `debug_b`，排序后锚点周仍是 `debug_a`，历史推导不变）。
 *
 * 没有 `domain_code` 的成员会被**剔除**：排班与落库都需要稳定标识，
 * 缺标识意味着这条名册记录不完整（写入端 bug），不应让它进入排班。
 */
export function listDebugRoster(): DebugTechnician[] {
  if (!snapshot) {
    warnNotReady();
    return [];
  }
  return snapshot.records
    .filter((record) => record.status === 'active')
    .flatMap((record) => {
      const role = record.roles.find(
        (item) => item.role === 'debug_technician' && item.active,
      );
      if (!role?.domainCode) return [];
      return [
        {
          id: role.domainCode,
          name: record.name,
          weekendRotation: role.weekendRotation,
        },
      ];
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 调试师标识是否属于**在岗**名册（新建预约 / 暂停时的合法性校验） */
export function isActiveDebugTechnicianCode(domainCode: string): boolean {
  return listDebugRoster().some((technician) => technician.id === domainCode);
}

/**
 * 调试师标识 → 展示名，**含已停用成员**。
 *
 * 这是「停用不删除」的关键兑现点：历史 `debug_booking.technician_id` 与
 * `room_maintenance.room_id`（`room_type='debug'`）在成员停用后仍必须能显示姓名。
 * 未知标识返回 null，由调用方决定兜底（维保展示回退为原文）。
 */
export function resolveDebugTechnicianName(domainCode: string): string | null {
  if (!snapshot) {
    warnNotReady();
    return null;
  }
  return snapshot.byDomainCode.get('debug_technician')?.get(domainCode)?.name ?? null;
}

/**
 * 调试师标识 → 名册记录（**仅在职业角色**），供通知解析 open_id。
 *
 * 与 `resolveDebugTechnicianName` 的差别是刻意的：后者要回溯已停用成员的历史姓名，
 * 本函数只服务「给现在这个人发消息」，停用或角色已关闭时返回 null，
 * 由调用方走管理员兜底而不是发给一个已经离岗的账号。
 */
export function resolveDebugTechnicianStaff(
  domainCode: string,
): StaffRecord | null {
  if (!snapshot) {
    warnNotReady();
    return null;
  }
  const record = snapshot.byDomainCode.get('debug_technician')?.get(domainCode);
  if (!record || record.status !== 'active') return null;
  const role = record.roles.find(
    (item) => item.role === 'debug_technician' && item.active,
  );
  return role ? record : null;
}

/** 组长姓名（用于把「陈十组」这类组名匹配到组长） */
export function listTeamLeaderNames(): string[] {
  return listActiveStaffByRole('team_leader').map((record) => record.name);
}

/** 妆造师姓名（第二期接入妆造域时使用；本轮用作运维诊断） */
export function listMakeupArtistNames(): string[] {
  return listActiveStaffByRole('makeup_artist').map((record) => record.name);
}

/** 全部名册记录（含停用），供管理端列表使用 */
export function listAllStaff(): StaffRecord[] {
  return snapshot?.records.slice() ?? [];
}

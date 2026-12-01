import { resolveAdminUserIds } from './admin-ids';
import {
  listTeamLeaderNames,
  resolveRolesByUserId,
} from './staff-registry';
import {
  USER_PERMISSIONS,
  type UserPermission,
  type UserProfileResponse,
  type UserRole,
} from '@shared/user-profile';

/**
 * 角色与权限判定的**唯一入口**（服务端）。
 *
 * ## 数据来源（2026-09 起）
 *
 * - **业务角色**（operator / makeup_artist / debug_technician / branch_viewer / team_leader）
 *   来自名册：`staff` + `staff_role` 两张表，经 `./staff-registry.ts` 的进程内快照同步读取。
 *   管理员在管理端增删人员与角色，不再需要改代码。
 * - **admin** 来自部署配置的不可变 userId 白名单（`resolveAdminUserIds()`），
 *   **不可页面化**。理由见 `docs/adr/0008-roster-is-data-admin-stays-hardcoded.md`：
 *   这条白名单一旦可写，「谁有权改权限」就没有根，且最后一个管理员被误删后只能改代码恢复。
 *
 * ## 两条被刻意删除的旧行为（别再加回来）
 *
 * 1. **按姓名匹配角色**。旧实现拿 `userName` 去比 `MAKEUP_ARTIST_NAMES` /
 *    `DEBUG_TECHNICIAN_NAMES` / `TEAM_LEADER_NAMES` 等环境变量名单。姓名可变、可重名，
 *    一次改名就静默丢权限、一次重名就静默多一份权限；而且在「名字看起来对」的时候
 *    完全没有症状。现在角色一律挂在平台注入的**不可变 userId** 上。
 * 2. **`roles.length === 0 → operator` 的隐式回落**。它会让「停用某人的角色」变成
 *    「他获得了创建预约的权限」——一次真实的非预期提权。没有角色就是没有角色。
 */
export function getTeamLeaderNames(): string[] {
  return listTeamLeaderNames();
}

/**
 * 解析某人的角色集合。
 *
 * fail-closed：名册快照未就绪（启动中或加载失败）时业务角色为空。
 * `admin` 不受快照影响——它是部署配置，不依赖数据库。
 *
 * ⚠️ 参数只有 `userId`。旧签名里的 `userName` 已删除：它唯一的作用是按姓名匹配角色，
 * 而那条路已被移除；留着这个参数只会诱使后来者重新按姓名判定。
 */
export function resolveUserRoles(userId?: string): UserRole[] {
  const roles: UserRole[] = [];

  const uId = (userId ?? '').trim();
  if (uId && resolveAdminUserIds().includes(uId)) {
    roles.push('admin');
  }

  for (const role of resolveRolesByUserId(uId)) {
    if (!roles.includes(role)) roles.push(role);
  }

  return roles;
}

/**
 * 冲突日志可见性判定（验收票 04，由原 `isPrivilegedRequester` 解耦改名）：
 * 仅 **admin** 免过滤看到全量；其余一切角色（含组长 / 分部查看者 / 妆造师——
 * 角色矩阵「不展示冲突日志等管理面板」）只能看到自己是当事人/创建者的行。
 *
 * 原函数曾以「预约列表脱敏」自述，但全仓唯一消费点是 `getConflicts`，
 * 且把 branch_viewer / team_leader / makeup_artist 放进了免过滤名单——
 * 与角色矩阵正面冲突（服务端全量下发、仅靠前端隐藏）。解耦后语义收紧为 admin-only。
 *
 * fail-closed：requester 缺失视为非 admin → 过滤照常生效。
 */
export function isConflictLogViewer(requester?: {
  userId?: string;
  userName?: string;
  roles?: string[];
}): boolean {
  if (!requester) return false;
  const directRoles = requester.roles && requester.roles.length > 0 ? requester.roles : [];
  const resolvedRoles = resolveUserRoles(requester.userId);
  const allRoles = [...new Set([...directRoles, ...resolvedRoles])];
  return allRoles.includes('admin');
}

/**
 * 预约创建白名单（验收票 03 + 22①）：仅**运营或管理员**可发起预约。
 * 直播单约 / 批量 / 联动、调试四个创建端点共用（控制器层判定）。
 *
 * 取白名单而非妆造域的黑名单模式：要挡的角色不止一个（妆造师/调试师/组长/查看者），
 * 黑名单每加一个角色就漏一处；与 `AdminGuard`（白名单为空即锁死）、
 * `resolveUserRoles`（快照未就绪返回空）同属 fail-closed 立场。
 * 首次登录自动登记即授 operator（ADR-0008），合法运营不误伤。
 */
export function canCreateBooking(userId?: string): boolean {
  const roles = resolveUserRoles(userId);
  return roles.includes('operator') || roles.includes('admin');
}

/**
 * 线上调试组长（2026-10-13）：只看调试师档期页 + 做调试预约，其他一律没有。
 */
export function isDebugLeaderUser(userId?: string): boolean {
  return resolveUserRoles(userId).includes('debug_leader');
}

/**
 * 调试预约创建白名单：原 `canCreateBooking`（operator/admin）**加上**线上调试组长。
 *
 * 之所以拆一个函数而不是直接放宽 `canCreateBooking`：后者被直播单约/批量/联动与
 * 妆造创建端点共用——线上组长只能做调试预约，放进共用白名单会把直播/妆造也放行。
 * 直播/妆造的守卫继续走 `canCreateBooking`（调试端点则单独走本函数）。
 */
export function canCreateDebugBooking(userId?: string): boolean {
  return canCreateBooking(userId) || isDebugLeaderUser(userId);
}

export function buildUserProfile(
  userId: string,
  userName: string,
): UserProfileResponse {
  const roles = resolveUserRoles(userId);

  return {
    userId,
    name: userName,
    roles,
    permissions: [...new Set(roles.flatMap((role) => USER_PERMISSIONS[role]))],
  };
}

export function hasPermission(
  permissions: UserPermission[] | undefined,
  required: UserPermission,
): boolean {
  return permissions?.includes(required) ?? false;
}

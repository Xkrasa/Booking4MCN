export type UserRole =
  | 'operator'
  | 'makeup_artist'
  | 'debug_technician'
  | 'admin'
  | 'branch_viewer'
  | 'team_leader'
  | 'debug_leader';

/**
 * 全部**业务角色**（不含 `admin`）。
 *
 * `admin` 刻意不在此列：它由部署配置的不可变 `userId` 白名单决定，不可页面化
 * （见 `docs/adr/0008-roster-is-data-admin-stays-hardcoded.md`）。名册表里也不会出现它。
 */
export const USER_ROLES: readonly UserRole[] = [
  'operator',
  'makeup_artist',
  'debug_technician',
  'branch_viewer',
  'team_leader',
  'debug_leader',
];

/** 名册里存储的角色是 varchar，读回来是 string：此处收窄为域联合 */
export function isUserRole(value: string): value is UserRole {
  return (USER_ROLES as readonly string[]).includes(value);
}

export type UserPermission =
  | 'live_booking.create'
  | 'makeup_booking.create'
  | 'debug_booking.create'
  | 'debug_booking.confirm'
  | 'schedule.read'
  | 'schedule.feedback'
  | 'schedule.admin'
  /** 直播间大屏（含房间墙与「本周预约」抽屉）。刻意与 `schedule.read` 分开：
   *  妆造师与调试师也持有 `schedule.read`，复用会把挂电视的经营大屏开给他们。 */
  | 'live_wall.read';

export interface UserProfileResponse {
  userId: string;
  name: string;
  roles: UserRole[];
  permissions: UserPermission[];
}

export const USER_PERMISSIONS: Record<UserRole, readonly UserPermission[]> = {
  operator: [
    'live_booking.create',
    'makeup_booking.create',
    'debug_booking.create',
    'schedule.read',
    'schedule.feedback',
    'live_wall.read',
  ],
  makeup_artist: ['schedule.read', 'schedule.feedback'],
  /** 调试师只做「调试确认」：不能创建、不能取消、不改变档期 */
  debug_technician: ['schedule.read', 'debug_booking.confirm'],
  admin: [
    'live_booking.create',
    'makeup_booking.create',
    'debug_booking.create',
    'debug_booking.confirm',
    'schedule.read',
    'schedule.feedback',
    'schedule.admin',
    'live_wall.read',
  ],
  branch_viewer: ['schedule.read', 'live_wall.read'],
  team_leader: ['schedule.read', 'live_wall.read'],
  /**
   * 线上调试组长（2026-10-13）：只看调试师档期页 + 做调试预约，其他一律没有。
   * 无 `schedule.read`：不给排班总览只读入口（与 branch_viewer/team_leader 的区别）；
   * 档期数据由调试预约页自行调用 `GET /api/debug-bookings`（仅登录即可，无角色门槛）。
   */
  debug_leader: ['debug_booking.create'],
};

/** 解析逗号分隔名单，默认值仅在变量完全未配置时生效。 */
export function parseNameList(
  value: string | undefined,
  fallback: string[] = [],
): string[] {
  if (value === undefined) return [...fallback];

  return value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

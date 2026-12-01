import type { UserRole } from './user-profile';

/**
 * 人员名册的前后端契约（管理端页面）。
 *
 * 「人」与「角色」拆成两层：`staff` 管这个人在不在职，`staff_role` 管他能做什么。
 * 数据模型与决策依据见 `docs/adr/0008-roster-is-data-admin-stays-hardcoded.md`
 * 与 `docs/adr/0009-roles-bind-to-immutable-user-id.md`。
 */

export type StaffStatus = 'active' | 'disabled';

export const STAFF_STATUS_LABELS: Record<StaffStatus, string> = {
  active: '在职',
  disabled: '已停用',
};

/** 业务角色的中文名（`admin` 不在名册里，故不在此表） */
export const USER_ROLE_LABELS: Record<UserRole, string> = {
  operator: '运营',
  makeup_artist: '妆造师',
  debug_technician: '调试师',
  branch_viewer: '分部查看',
  team_leader: '组长',
  debug_leader: '线上调试组长',
  admin: '管理员',
};

/**
 * 需要**稳定域内标识**的角色。
 *
 * 这些角色的标识会被写进业务表的字符串列
 * （`debug_booking.technician_id`、`room_maintenance.room_id` 等），
 * 因此必须有值，否则排班与历史解析都会失去锚点。
 */
export const ROLES_REQUIRING_DOMAIN_CODE: readonly UserRole[] = [
  'debug_technician',
  'makeup_artist',
];

export interface StaffRoleView {
  role: UserRole;
  /** 角色本身是否启用（与「这个人是否在职」是两件事） */
  active: boolean;
  /** 域内标识（`debug_a` / uuid）；只有需要它的角色才有值 */
  domainCode: string | null;
  /**
   * 历史字段：是否参与过周六大小周轮值。
   * 2026-11-16 起周六不再自动轮值（周末默认休息、管理员逐档加开），该字段不参与排班。
   */
  weekendRotation: boolean;
}

export interface StaffMemberView {
  id: string;
  /** 平台数字 userId：鉴权主键，不可修改 */
  userId: string;
  name: string;
  openId: string | null;
  /**
   * 本人负责的妆造工位名（逗号分隔，如 `妆造师A,妆造师B`）；空表示不负责任何工位。
   * 归属判定走它：档位名的负责人在此登记后即可录入该工位考勤。
   */
  artistSlots: string | null;
  status: StaffStatus;
  roles: StaffRoleView[];
  /** NULL = 管理员尚未处理过这个人（页面上的「待分配」判据） */
  reviewedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface StaffListResponse {
  items: StaffMemberView[];
  /** 「待分配」人数（`reviewedAt` 为空） */
  pendingCount: number;
}

export interface SetStaffStatusBody {
  status: StaffStatus;
}

export interface StaffMutationResponse {
  id: string;
  message: string;
  /**
   * 本次操作顺带释放的未来调试预约条数。
   * 只有「停用调试师角色」或「停用在职的调试师」时才可能非零——这是「停用即释放其名下未来
   * 预约」规则的可见证据（见 `docs/adr/0010-people-and-resources-are-disabled-not-deleted.md`）。
   */
  releasedBookingCount: number;
}

export interface SetStaffRoleBody {
  role: UserRole;
  active: boolean;
  /** 需要域内标识的角色必填；留空时服务端自动生成 uuid */
  domainCode?: string | null;
  /**
   * 历史字段，仅为兼容旧客户端保留；服务端不再校验轮值组人数，也不再据此推导排班。
   */
  weekendRotation?: boolean;
}

export interface UpdateStaffBody {
  /** 通知投递用的 open_id（自建应用视角）；留空表示暂不接收通知 */
  openId?: string | null;
  /** 负责的妆造工位名，逗号分隔；仅妆造师角色有效，留空表示不负责任何工位 */
  artistSlots?: string | null;
}

/**
 * 页面上的角色选项（`admin` 不可在名册里增删，因此不在选项中）。
 *
 * 以 `enum` 而不是裸数组声明，是为了让入参 DTO 能用 `@IsEnum` 校验
 * （项目的 lint 规则要求被校验的非原始类型属性走 `@IsEnum`）。
 * 列表仍由枚举派生，保持单一来源。
 */
export enum AssignableRoleEnum {
  operator = 'operator',
  debug_technician = 'debug_technician',
  makeup_artist = 'makeup_artist',
  team_leader = 'team_leader',
  branch_viewer = 'branch_viewer',
  debug_leader = 'debug_leader',
}

export const ASSIGNABLE_ROLES: readonly UserRole[] = Object.values(
  AssignableRoleEnum,
);

/** 统一提示：需要域内标识的角色不能留空标识 */
export const DOMAIN_CODE_REQUIRED_MESSAGE =
  '该角色需要域内标识（如 debug_a），不能留空';

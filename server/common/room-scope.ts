/**
 * 直播间「可预约范围」判定——全仓**唯一**规则实现(规则主缝)。
 *
 * 预约页的房间列表过滤(服务端隐藏)与建单校验(拒绝文案)共用本函数,
 * 杜绝两处口径漂移;两处消费方各取所需:列表看 `hidden`,校验看 `allowed` +
 * `message`。当前不存在「可见但不可约」的中间态——`RoomScopeDecision` 以
 * 可辨识联合钉死「放行 / 拒绝」这两个合法状态,不预留第三态。
 *
 * ## 判定口径(docs/adr/0023-room-booking-scope-follows-warehouse-operator-groups.md)
 *
 * - **未绑定 = 不限制**:`boundGroups` 为空 → 一律放行(所有有建单权的人都能约),
 *   与既有房间行为完全一致;绑定 ≥1 组 = 白名单,不设「禁止预约」态。
 * - **判定主体是登录人姓名**:按姓名查数仓「运营→组」映射(近 90 天最新一条),
 *   组名与绑定集合**精确相等**任一命中即放行。
 * - **无组长姓名兜底**:严格按组归属。若组长本人不带主播导致映射无记录,
 *   属可接受的边缘(需要时在数仓侧补记录),不在代码里特判——特判会把
 *   「谁能约」重新分裂成代码里的一份名单,正是本次改动要消灭的东西。
 * - **精确相等,无包含匹配**:「组长甲组」不命中「长甲组」。数仓组名是配置项
 *   而非自由文本,包含匹配会让「华东组」意外命中「华东一组」,且这种越权
 *   没有任何症状;宁可误拒(文案会明说缺哪个组)也不静默放行。
 * - **数仓不可用 fail-closed**:绑定了组的房间对所有人隐藏、建单拒绝,
 *   文案明说数仓暂不可用;未绑定房间不受影响(主流程不被外部故障拖累)。
 *   没有「名单回退」——应急名单方案已裁定废弃,不复活。
 * - **查无此人 = 未命中**:登录人不在映射中(含 trim 后为空串)走拒绝路径,
 *   与「在映射中但组没命中」同因同果,不区分文案。
 */

/** 判定输入:四个参数全部可由调用方平传(建单校验与列表过滤共用)。 */
export interface RoomScopeInput {
  /** 该直播间绑定的数仓组名集合(空数组 = 未绑定 = 不限制)。 */
  boundGroups: string[];
  /** 登录人姓名(原始值即可,函数内部 trim)。 */
  operatorName: string;
  /** 数仓「运营姓名 → 组名」映射(近 90 天最新一条,组名精确值)。 */
  groupMap: Map<string, string>;
  /** 数仓映射是否查询成功(false = 查询失败/不可用,非「空映射」)。 */
  warehouseAvailable: boolean;
}

/**
 * 判定输出:`allowed` 管建单,`hidden` 管列表过滤,`message` 管拒绝文案。
 *
 * 可辨识联合——规则只有「放行 / 拒绝」两个合法状态,不存在「可见但不可约」的
 * 中间态;类型层面钉死,消费方无需对字段组合做兜底(校验方在 `allowed=false`
 * 分支里拿到的 `message` 恒为 string)。
 */
export type RoomScopeDecision =
  /** 放行:可建单、列表可见、无文案。 */
  | { allowed: true; hidden: false; message: null }
  /** 拒绝:不可建单、列表隐藏;文案从绑定组或数仓状态派生。 */
  | { allowed: false; hidden: true; message: string };

/** 数仓不可用且房间有绑定时的统一文案(fail-closed,明说原因)。 */
const WAREHOUSE_UNAVAILABLE_MESSAGE =
  '数仓暂不可用,无法校验该直播间预约权限,请稍后重试';

/**
 * 判定「当前登录人能否预约该直播间」。纯函数,无 IO、无框架依赖。
 *
 * @example
 * // 命中任一绑定组 → 放行
 * resolveRoomScope({ boundGroups: ['组长甲组'], operatorName: '组长甲',
 *   groupMap, warehouseAvailable: true })
 * // → { allowed: true, hidden: false, message: null }
 */
export function resolveRoomScope(input: RoomScopeInput): RoomScopeDecision {
  const { boundGroups, operatorName, groupMap, warehouseAvailable } = input;

  // 未绑定 = 不限制:房间无范围配置,行为与改动前完全一致。
  if (boundGroups.length === 0) {
    return { allowed: true, hidden: false, message: null };
  }

  // fail-closed:有绑定但校验不了权限时,拒绝而非放行——限制不能在
  // 数仓故障窗口形同虚设。未绑定房间在上方已提前放行,不受影响。
  if (!warehouseAvailable) {
    return { allowed: false, hidden: true, message: WAREHOUSE_UNAVAILABLE_MESSAGE };
  }

  // 登录人 trim 后查组;查无此人(不在映射中)视为未命中,走同一条拒绝路径。
  const operatorGroup = groupMap.get(operatorName.trim());
  const matched = operatorGroup !== undefined && boundGroups.includes(operatorGroup);
  if (matched) {
    return { allowed: true, hidden: false, message: null };
  }

  // 全部未命中:文案从绑定组派生(顿号连接),绑定改了文案自动跟随。
  return {
    allowed: false,
    hidden: true,
    message: `该直播间仅 ${boundGroups.join('、')} 可预约`,
  };
}

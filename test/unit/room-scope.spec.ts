import { resolveRoomScope } from '@server/common/room-scope';

/**
 * 缝 1(规则主缝)纯函数单测——房间可预约范围判定的全部规则在此钉死。
 * 只断言外部行为(可约/拒绝/隐藏的结果与文案),不进容器、不碰库。
 * 判定口径依据 docs/adr/0023-room-booking-scope-follows-warehouse-operator-groups.md。
 */
describe('resolveRoomScope — 房间可预约范围判定(规则主缝)', () => {
  // 基准数仓映射:三个运营分属三组,覆盖命中/未命中/查无此人三条路。
  const GROUP_MAP = new Map<string, string>([
    ['组长甲', '组长甲组'],
    ['组长丙', '组长丙组'],
    ['组长乙', '组长乙组'],
  ]);

  it('AC1: 命中单个绑定组 → 可约、不隐藏、无文案', () => {
    const result = resolveRoomScope({
      boundGroups: ['组长甲组'],
      operatorName: '组长甲',
      groupMap: GROUP_MAP,
      warehouseAvailable: true,
    });
    expect(result).toEqual({ allowed: true, hidden: false, message: null });
  });

  it('AC1: 多个绑定组任一命中 → 可约', () => {
    const result = resolveRoomScope({
      boundGroups: ['组长甲组', '组长丙组'],
      operatorName: '组长丙',
      groupMap: GROUP_MAP,
      warehouseAvailable: true,
    });
    expect(result).toEqual({ allowed: true, hidden: false, message: null });
  });

  it('AC2: 全部未命中 → 拒绝且隐藏,文案从绑定组派生(顿号连接)', () => {
    const result = resolveRoomScope({
      boundGroups: ['组长甲组', '组长丙组'],
      operatorName: '组长乙',
      groupMap: GROUP_MAP,
      warehouseAvailable: true,
    });
    expect(result).toEqual({
      allowed: false,
      hidden: true,
      message: '该直播间仅 组长甲组、组长丙组 可预约',
    });
  });

  it('AC2: 登录人不在映射中(查无此人)→ 视为未命中,同拒绝路径', () => {
    const result = resolveRoomScope({
      boundGroups: ['组长甲组'],
      operatorName: '张三丰',
      groupMap: GROUP_MAP,
      warehouseAvailable: true,
    });
    expect(result).toEqual({
      allowed: false,
      hidden: true,
      message: '该直播间仅 组长甲组 可预约',
    });
  });

  it('AC3: 数仓不可用且房间有绑定 → fail-closed 拒绝,文案明说数仓暂不可用', () => {
    const result = resolveRoomScope({
      boundGroups: ['组长甲组'],
      operatorName: '组长甲', // 即便这个人本会命中,故障窗口内照样拒绝
      groupMap: GROUP_MAP,
      warehouseAvailable: false,
    });
    expect(result).toEqual({
      allowed: false,
      hidden: true,
      message: '数仓暂不可用,无法校验该直播间预约权限,请稍后重试',
    });
  });

  it('AC3: 数仓不可用但房间无绑定 → 不受影响,照常可约', () => {
    const result = resolveRoomScope({
      boundGroups: [],
      operatorName: '组长乙',
      groupMap: new Map(),
      warehouseAvailable: false,
    });
    expect(result).toEqual({ allowed: true, hidden: false, message: null });
  });

  it('AC4: 房间无绑定 → 不限制(可约、不隐藏、无文案)', () => {
    const result = resolveRoomScope({
      boundGroups: [],
      operatorName: '随便谁',
      groupMap: new Map(), // 未绑定房间不查映射,空映射也放行
      warehouseAvailable: false, // 未绑定房间连数仓可用性都不看
    });
    expect(result).toEqual({ allowed: true, hidden: false, message: null });
  });

  it('AC5: 登录人姓名首尾空白被 trim 后参与判定', () => {
    const result = resolveRoomScope({
      boundGroups: ['组长甲组'],
      operatorName: '  组长甲  ',
      groupMap: GROUP_MAP,
      warehouseAvailable: true,
    });
    expect(result).toEqual({ allowed: true, hidden: false, message: null });
  });

  it('AC5: 组名精确相等匹配,无包含匹配(子串不命中)', () => {
    const result = resolveRoomScope({
      // 登录人的组「组长甲」是绑定组「组长甲组」的子串,不得因此放行
      boundGroups: ['组长甲组'],
      operatorName: '某运营',
      groupMap: new Map([['某运营', '组长甲']]),
      warehouseAvailable: true,
    });
    expect(result).toEqual({
      allowed: false,
      hidden: true,
      message: '该直播间仅 组长甲组 可预约',
    });
  });
});

import { buildUserProfile, hasPermission, resolveUserRoles } from '@server/common/roles';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { parseNameList } from '@shared/user-profile';
import { seedStaffRoster } from './support/staff-roster';

/**
 * 角色与权限判定。
 *
 * 这一轮把角色的数据源从「按登录姓名比环境变量名单」换成了「名册（`staff` + `staff_role`）」，
 * 因此用例不再用环境变量伪造角色，而是装配名册快照。断言的重心也随之变化：
 * 下面几条守的是**新模型的判定规则**（挂 userId、停用语义、无隐式回落、fail-closed），
 * 而不是某一份具体名单。
 */
describe('user profile roles', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
  });

  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  it('角色来自名册：同一份名册决定 roles 与 permissions', () => {
    seedStaffRoster([
      { userId: 'user-1', name: '许诺', roles: [{ role: 'makeup_artist' }] },
      { userId: 'user-2', name: '侯彦强', roles: [{ role: 'branch_viewer' }] },
      { userId: 'user-3', name: '赵一', roles: [{ role: 'team_leader' }] },
    ]);

    expect(buildUserProfile('user-1', '许诺').roles).toEqual(['makeup_artist']);
    expect(buildUserProfile('user-2', '侯彦强').roles).toEqual(['branch_viewer']);
    expect(buildUserProfile('user-3', '赵一').roles).toEqual(['team_leader']);
    // team_leader 只读：排班读 + 大屏读（2026-11-04 新增大屏点位，见 spec「权限与页面守卫」）
    expect(buildUserProfile('user-3', '赵一').permissions).toEqual([
      'schedule.read',
      'live_wall.read',
    ]);
    // 妆造师持有 schedule.read 但**没有**大屏点位：否则挂电视的经营大屏会对他们敞开
    expect(buildUserProfile('user-1', '许诺').permissions).not.toContain('live_wall.read');
  });

  it('角色挂在 userId 上：**改名不丢权限**（姓名只作展示）', () => {
    seedStaffRoster([
      { userId: 'user-1', name: '许诺', roles: [{ role: 'makeup_artist' }] },
    ]);

    const before = buildUserProfile('user-1', '许诺');
    const renamed = buildUserProfile('user-1', '许诺（改名后）');

    expect(renamed.roles).toEqual(before.roles);
    expect(renamed.roles).toEqual(['makeup_artist']);
    // 展示名跟随登录上下文，不做持久化判定
    expect(renamed.name).toBe('许诺（改名后）');
  });

  it('不重名叠加：两个同名的人各按自己的 userId 取角色', () => {
    seedStaffRoster([
      { userId: 'user-a', name: '张三', roles: [{ role: 'makeup_artist' }] },
      { userId: 'user-b', name: '张三', roles: [{ role: 'operator' }] },
    ]);

    expect(resolveUserRoles('user-a')).toEqual(['makeup_artist']);
    expect(resolveUserRoles('user-b')).toEqual(['operator']);
  });

  it('admin 走不可变的 userId 白名单，与名册无关', () => {
    const adminId = '1000000000000001';
    // 名册里即使把这个 userId 配成别的角色，admin 也必须成立
    seedStaffRoster([
      { userId: adminId, name: '管理员乙', roles: [{ role: 'makeup_artist' }] },
    ]);

    const profile = buildUserProfile(adminId, '管理员乙');
    expect(profile.roles).toContain('admin');
    expect(profile.roles).toContain('makeup_artist');
    expect(profile.permissions).toContain('schedule.admin');
    expect(profile.permissions).toContain('schedule.feedback');
  });

  it('**没有隐式 operator 回落**：名册里没有这个人 → 角色为空、权限为空', () => {
    seedStaffRoster([{ userId: 'user-1', name: '许诺', roles: [{ role: 'makeup_artist' }] }]);

    const profile = buildUserProfile('user-unknown', '普通运营');
    expect(profile.roles).toEqual([]);
    expect(profile.permissions).toEqual([]);
    expect(hasPermission(profile.permissions, 'live_booking.create')).toBe(false);
  });

  it('停用人员 → 角色为空（停用是有意义的，不会退化成 operator）', () => {
    seedStaffRoster([
      {
        userId: 'user-1',
        name: '许诺',
        status: 'disabled',
        roles: [{ role: 'makeup_artist' }],
      },
    ]);

    expect(buildUserProfile('user-1', '许诺').roles).toEqual([]);
  });

  it('停用单个角色：该角色不计，其它角色不受影响', () => {
    seedStaffRoster([
      {
        userId: 'user-1',
        name: '兼职者',
        roles: [
          { role: 'makeup_artist', active: false },
          { role: 'team_leader' },
        ],
      },
    ]);

    expect(resolveUserRoles('user-1')).toEqual(['team_leader']);
  });

  it('快照未就绪时 fail-closed：业务角色为空，但 admin 仍成立（它不依赖数据库）', () => {
    resetStaffSnapshotForTests();

    expect(resolveUserRoles('user-1')).toEqual([]);
    const adminId = '1000000000000001';
    expect(resolveUserRoles(adminId)).toEqual(['admin']);
    expect(buildUserProfile('user-1', '任何人').permissions).toEqual([]);
  });

  it('operator 是显式角色（登录自动登记时写入），拥有创建预约的权限', () => {
    seedStaffRoster([{ userId: 'user-5', name: '普通运营', roles: [{ role: 'operator' }] }]);

    const profile = buildUserProfile('user-5', '普通运营');
    expect(profile.roles).toEqual(['operator']);
    expect(hasPermission(profile.permissions, 'live_booking.create')).toBe(true);
    expect(hasPermission(profile.permissions, 'schedule.admin')).toBe(false);
  });

  it('线上调试组长（debug_leader）：只有 debug_booking.create，无直播/妆创建、无排班只读', () => {
    seedStaffRoster([
      { userId: 'user-leader', name: '组长甲', roles: [{ role: 'debug_leader' }] },
    ]);

    const profile = buildUserProfile('user-leader', '组长甲');
    expect(profile.roles).toEqual(['debug_leader']);
    expect(hasPermission(profile.permissions, 'debug_booking.create')).toBe(true);
    expect(hasPermission(profile.permissions, 'live_booking.create')).toBe(false);
    expect(hasPermission(profile.permissions, 'makeup_booking.create')).toBe(false);
    // 与 branch_viewer/team_leader 的区别：不给排班总览只读入口
    expect(hasPermission(profile.permissions, 'schedule.read')).toBe(false);
  });

  it('parses configured name lists without emitting blanks', () => {
    expect(parseNameList(' 张三 ,李四,,')).toEqual(['张三', '李四']);
    expect(parseNameList(undefined, ['默认'])).toEqual(['默认']);
    expect(parseNameList('', [])).toEqual([]);
  });
});

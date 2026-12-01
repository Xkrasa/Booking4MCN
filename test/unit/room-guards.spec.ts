import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { makeupRoom } from '@server/database/schema';
import { requireRoomBookable } from '@server/common/room-bookable';

import { fake } from '../helpers/test-doubles';
/**
 * 房间守卫（票 09 有效性 + 可预约范围）：
 * - 有效性（票 09）：房间不存在 / 已停用 → 400。此前两域创建路径都不复查房间行：
 *   不存在 → 静默放行 → INSERT 撞外键 23503 → 无解释 500；停用 → 仅靠前端下拉隐藏，
 *   直调 API 仍可建单。
 * - 可预约范围：房间绑定了数仓运营组后仅组内运营可约；组外 403 且文案从
 *   绑定组派生；数仓不可用 fail-closed；未绑定房间不限制（任意有建单权者照常可约）。
 *   房间名不参与任何权限判定——钉「房间名含 A5 但无绑定 → 放行」证明旧的房间名
 *   正则特判已死。规则本体见 server/common/room-scope.ts（房间范围裁定见
 *   docs/adr/0023-room-booking-scope-follows-warehouse-operator-groups.md）。
 *
 * 断言边界（两层）：
 * 1. 守卫本体——直播域经私有 assertRoomPermission（三入口共用，fake 依赖注入直戳
 *    该私有接缝的既有手法）、妆造域直测共享 helper requireRoomBookable
 *    （makeup-booking.service 已改为直接调用 helper，无中间层）；
 * 2. **公开入口接线锚点**——「守卫在创建入口的接线是一行调用」若只测私有方法，
 *    删掉调用行测试仍会全绿（评审 ② 指出的静默回归面），故补一条走
 *    createBatchBookings 公开路径的断言钉住接线确实存在（batch 的替身需求最少）。
 */

type RoomGuard = (
  roomId: string,
  userName: string,
  isAdmin?: boolean,
) => Promise<void>;
type MakeupGuard = (roomId: string) => Promise<unknown>;

/**
 * 守卫共用同一连接发两条查询：房间行（select→from→where→limit→await）与
 * 绑定组（select→from→where→await）。链式对象对两条查询共用方法，靠
 * 「limit 是否被调用」自然分流：limit 只出现在房间查询上；绑定查询在 where
 * 之后直接 await——链对象自身 thenable，决议为该房间的绑定组集合。
 */
const makeGuardDb = (
  room: { name: string; active: boolean } | null,
  boundGroups: string[],
): unknown => {
  const chain = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn(async () => (room ? [room] : [])),
    then: (resolve: (rows: Array<{ groupName: string }>) => void): Promise<void> =>
      // 绑定查询决议为 drizzle 行形状（守卫侧 map 取 groupName），不是裸字符串
      Promise.resolve(boundGroups.map((groupName) => ({ groupName }))).then(resolve),
  };
  return chain;
};

const noopDeps = (): never => fake(({}));

/** 数仓「运营→组」映射替身：对象字面量即用例声明的数仓事实（构造参数处经 fake() 收窄）。 */
const warehouse = (map: Record<string, string>, available = true): unknown => ({
  getOperatorGroupMembersCached: jest.fn().mockResolvedValue({
    map: new Map(Object.entries(map)),
    available,
  }),
});

function liveRoomGuard(
  room: { name: string; active: boolean } | null,
  opts: {
    boundGroups?: string[];
    warehouseMap?: Record<string, string>;
    warehouseAvailable?: boolean;
  } = {},
): RoomGuard {
  const svc = new LiveBookingService(
    fake(makeGuardDb(room, opts.boundGroups ?? [])),
    noopDeps(),
    fake(warehouse(opts.warehouseMap ?? {}, opts.warehouseAvailable ?? true)),
    noopDeps(),
    noopDeps(),
    noopDeps(),
    noopDeps(),
    noopDeps(),
  );
  const guard = (
    svc as unknown as { assertRoomPermission: RoomGuard }
  ).assertRoomPermission;
  return (roomId, userName, isAdmin = false) =>
    guard.call(svc, roomId, userName, isAdmin);
}

function makeupRoomGuard(room: { name: string; active: boolean } | null): MakeupGuard {
  // 妆造侧守卫是共享 helper requireRoomBookable（makeup-booking.service 直接调用），
  // 这里直测 helper 本体（不经过 MakeupBookingService）；妆造域不做范围绑定，无绑定查询
  return (roomId) =>
    requireRoomBookable(fake(makeGuardDb(room, [])), makeupRoom, roomId, 'makeup');
}

describe('房间守卫（票 09 有效性 + 可预约范围）', () => {
  describe('直播域 assertRoomPermission（createBooking / batch / combined 三入口共用）', () => {
    it('房间不存在 → 400「直播间不存在」', async () => {
      await expect(liveRoomGuard(null)('nope', '运营甲')).rejects.toThrow(
        '直播间不存在，请刷新页面后重选',
      );
    });

    it('房间已停用 → 400「该直播间已停用」', async () => {
      await expect(
        liveRoomGuard({ name: '直播间C', active: false })('r-1', '运营甲'),
      ).rejects.toThrow('该直播间已停用，不可新建预约');
    });

    it('绑定「组长甲组」+ 组内运营（数仓映射命中）→ 放行', async () => {
      // 王操作刻意不在旧默认名单（组长乙/组长甲）里：放行只能来自新范围判定
      await expect(
        liveRoomGuard(
          { name: '直播间A5', active: true },
          { boundGroups: ['组长甲组'], warehouseMap: { 王操作: '组长甲组' } },
        )('r-a5', '王操作'),
      ).resolves.toBeUndefined();
    });

    it('绑定「组长甲组」+ 组外运营 → 403，文案从绑定组派生', async () => {
      const promise = liveRoomGuard(
        { name: '直播间A5', active: true },
        { boundGroups: ['组长甲组'], warehouseMap: { 运营甲: '华东组' } },
      )('r-a5', '运营甲');
      await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
      await expect(promise).rejects.toThrow('该直播间仅 组长甲组 可预约');
    });

    it('房间有绑定 + 数仓不可用 → 403（fail-closed，文案明说数仓暂不可用）', async () => {
      const promise = liveRoomGuard(
        { name: '直播间A5', active: true },
        { boundGroups: ['组长甲组'], warehouseAvailable: false },
      )('r-a5', '组长乙');
      await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
      await expect(promise).rejects.toThrow('数仓暂不可用');
    });

    it('房间名含 A5 但未绑定组 → 放行（钉：房间名正则特判已死，房间名不参与判定）', async () => {
      // 运营甲不在任何名单/映射里，放行只能因为「未绑定 = 不限制」
      await expect(
        liveRoomGuard({ name: '直播间A5', active: true })('r-a5', '运营甲'),
      ).resolves.toBeUndefined();
    });

    it('未绑定普通房间 + 任意运营 → 放行', async () => {
      await expect(
        liveRoomGuard({ name: '直播间B', active: true })('r-2', '运营甲'),
      ).resolves.toBeUndefined();
    });
  });

    it('管理员豁免范围：组外也能约绑定房（ADR-0023 决策 8）', async () => {
      await expect(
        liveRoomGuard(
          { name: '直播间A5', active: true },
          { boundGroups: ['组长甲组'], warehouseMap: { 运营甲: '华东组' } },
        )('r-a5', '运营甲', true),
      ).resolves.toBeUndefined();
    });

    it('管理员豁免的是范围而不是房间有效性：停用房照旧 400', async () => {
      await expect(
        liveRoomGuard({ name: '直播间C', active: false })('r-1', '管理员', true),
      ).rejects.toThrow('该直播间已停用，不可新建预约');
    });

    it('管理员豁免时数仓不可用也放行（不查数仓）', async () => {
      await expect(
        liveRoomGuard(
          { name: '直播间A5', active: true },
          { boundGroups: ['组长甲组'], warehouseAvailable: false },
        )('r-a5', '管理员', true),
      ).resolves.toBeUndefined();
    });

  describe('妆造域（共享 helper requireRoomBookable，无范围绑定）', () => {
    it('房间不存在 → 400「化妆间不存在」', async () => {
      await expect(makeupRoomGuard(null)('nope')).rejects.toThrow(
        '化妆间不存在，请刷新页面后重选',
      );
    });

    it('房间已停用 → 400「该化妆间已停用」', async () => {
      await expect(
        makeupRoomGuard({ name: '化妆间2', active: false })('m-1'),
      ).rejects.toThrow('该化妆间已停用，不可新建预约');
    });
  });

  describe('公开入口接线锚点（防删调用行后测试仍绿）', () => {
    it('createBatchBookings 公开路径命中停用房间 → 400（钉住 batch 入口的守卫接线）', async () => {
      const svc = new LiveBookingService(
        fake(makeGuardDb({ name: '直播间C', active: false }, [])),
        noopDeps(),
        fake(warehouse({})),
        noopDeps(),
        noopDeps(),
        noopDeps(),
        noopDeps(),
        noopDeps(),
      );
      await expect(
        svc.createBatchBookings(
          {
            roomId: 'r-1',
            bookingDates: ['2026-09-14'],
            startHour: 10,
            endHour: 12,
            streamerNickname: '测试主播',
            streamerSphId: 'sph-test',
            operatorName: '运营甲',
            bookingType: 'trial',
          },
          'u-1',
          '运营甲',
        ),
      ).rejects.toThrow('该直播间已停用，不可新建预约');
    });
  });
});

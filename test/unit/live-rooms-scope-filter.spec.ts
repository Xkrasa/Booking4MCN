import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { liveRoom, roomGroupBinding } from '@server/database/schema';

import { fake } from '../helpers/test-doubles';
/**
 * 预约房间列表按登录人过滤（缝 2 接线锚点）：
 *
 * GET live-rooms 是预约页房间下拉的数据源。房间绑定数仓运营组后，列表只把
 * 该房间返回给命中任一绑定组的运营（服务端过滤，前端零改动）；判定本体收口在
 * 共享的 resolveRoomScope（server/common/room-scope.ts，与建单校验同一份规则，
 * 这里不重复实现——钉的是「过滤真的被接线到列表」）。
 *
 * fake 依赖构造仿 room-guards.spec：同一连接两条查询——活跃房间行
 * （select→from→where→orderBy→await）与全量绑定行（select→from→orderBy→await，
 * orderBy 供共享 helper loadBoundGroupsByRoom 的组名排序），
 * 按 from 收到的表名分流到各自链对象；链对象自身 thenable。
 */

type ListRow = { id: string; name: string; floor: number };
type BindingRow = { roomId: string; groupName: string };

const makeListDb = (rooms: ListRow[], bindings: BindingRow[]): unknown => {
  const roomChain = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    then: (resolve: (rows: ListRow[]) => void): Promise<void> =>
      Promise.resolve(rooms).then(resolve),
  };
  const bindingChain = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    then: (resolve: (rows: BindingRow[]) => void): Promise<void> =>
      Promise.resolve(bindings).then(resolve),
  };
  return {
    select: jest.fn(
      () =>
        ({
          from: (table: unknown) =>
            table === roomGroupBinding ? bindingChain : roomChain,
        }) as unknown,
    ),
  };
};

const noopDeps = (): never => fake(({}));

/** 数仓「运营→组」映射替身：对象字面量即用例声明的数仓事实（构造参数处经 fake() 收窄）。 */
const warehouse = (map: Record<string, string>, available = true): unknown => ({
  getOperatorGroupMembersCached: jest.fn().mockResolvedValue({
    map: new Map(Object.entries(map)),
    available,
  }),
});

function listService(
  opts: {
    rooms?: ListRow[];
    bindings?: BindingRow[];
    warehouseMap?: Record<string, string>;
    warehouseAvailable?: boolean;
  } = {},
): LiveBookingService {
  return new LiveBookingService(
    fake(makeListDb(opts.rooms ?? [], opts.bindings ?? [])),
    noopDeps(),
    fake(warehouse(opts.warehouseMap ?? {}, opts.warehouseAvailable ?? true)),
    noopDeps(),
    noopDeps(),
    noopDeps(),
    noopDeps(),
    noopDeps(),
  );
}

describe('GET live-rooms 按登录人过滤（房间可预约范围 · 列表侧）', () => {
  it('绑定「组长甲组」的房间对组外运营不可见', async () => {
    const svc = listService({
      rooms: [
        { id: 'r-a5', name: '直播间A5', floor: 5 },
        { id: 'r-b', name: '直播间B', floor: 3 },
      ],
      bindings: [{ roomId: 'r-a5', groupName: '组长甲组' }],
      warehouseMap: { 运营甲: '华东组' },
    });
    const { items } = await svc.getLiveRooms('运营甲');
    expect(items.map((r) => r.id)).toEqual(['r-b']);
  });

  it('命中绑定组的运营看到该房间（组内可见，多组任一命中）', async () => {
    const svc = listService({
      rooms: [
        { id: 'r-a5', name: '直播间A5', floor: 5 },
        { id: 'r-a6', name: '直播间A6', floor: 5 },
        { id: 'r-b', name: '直播间B', floor: 3 },
      ],
      bindings: [
        { roomId: 'r-a5', groupName: '组长甲组' },
        { roomId: 'r-a6', groupName: '华东组' },
      ],
      warehouseMap: { 王操作: '华东组' },
    });
    const { items } = await svc.getLiveRooms('王操作');
    // 王操作只在华东组：看到 A6 与未绑定的 B，看不到 A5；顺序保持 sortOrder
    expect(items.map((r) => r.id)).toEqual(['r-a6', 'r-b']);
  });

  it('未绑定房间对映射里查无此人的运营照常可见（既有列表行为不变）', async () => {
    const svc = listService({
      rooms: [{ id: 'r-b', name: '直播间B', floor: 3 }],
      bindings: [],
      warehouseMap: { 别组人: '组长甲组' },
    });
    const { items } = await svc.getLiveRooms('从未来过的人');
    expect(items.map((r) => r.id)).toEqual(['r-b']);
  });

  it('数仓不可用：绑组房间对组内成员也隐藏，未绑定房间照常返回（fail-closed 与建单同口径）', async () => {
    const svc = listService({
      rooms: [
        { id: 'r-a5', name: '直播间A5', floor: 5 },
        { id: 'r-b', name: '直播间B', floor: 3 },
      ],
      bindings: [{ roomId: 'r-a5', groupName: '组长甲组' }],
      warehouseMap: { 组长甲: '组长甲组' },
      warehouseAvailable: false,
    });
    const { items } = await svc.getLiveRooms('组长甲');
    expect(items.map((r) => r.id)).toEqual(['r-b']);
  });

  it('全部房间未绑定 + 数仓不可用 → 照常返回全部（未绑定路径不依赖数仓存活）', async () => {
    const svc = listService({
      rooms: [
        { id: 'r-b', name: '直播间B', floor: 3 },
        { id: 'r-c', name: '直播间C', floor: 4 },
      ],
      bindings: [],
      warehouseAvailable: false,
    });
    const { items } = await svc.getLiveRooms('任意运营');
    expect(items.map((r) => r.id)).toEqual(['r-b', 'r-c']);
  });
});

describe('GET live-rooms 管理员豁免（ADR-0023 决策 8）', () => {
  it('管理员看到全部房间，即使房间绑定了自己不在的组', async () => {
    const svc = listService({
      rooms: [
        { id: 'r-a5', name: '直播间A5', floor: 5 },
        { id: 'r-b', name: '直播间B', floor: 3 },
      ],
      bindings: [{ roomId: 'r-a5', groupName: '组长甲组' }],
      // 管理员不在任何组里——按运营口径会被过滤掉
      warehouseMap: { 运营甲: '华东组' },
    });
    const { items } = await svc.getLiveRooms('管理员乙', true);
    expect(items.map((r) => r.id)).toEqual(['r-a5', 'r-b']);
  });

  it('管理员豁免时不查数仓（数仓故障也不影响管理员看房间）', async () => {
    const svc = listService({
      rooms: [{ id: 'r-a5', name: '直播间A5', floor: 5 }],
      bindings: [{ roomId: 'r-a5', groupName: '组长甲组' }],
      warehouseAvailable: false,
    });
    const { items } = await svc.getLiveRooms('管理员乙', true);
    expect(items.map((r) => r.id)).toEqual(['r-a5']);
  });

  it('管理员列表的名字仍走 normalizeRoomName（不绕过既有归一化）', async () => {
    const svc = listService({
      // 真实脏数据形态：带「楼」字 + 全角括号，正是 normalizeRoomName 要处理的输入
      rooms: [{ id: 'r-a5', name: 'B13楼（B1）', floor: 5 }],
      bindings: [],
    });
    const { items } = await svc.getLiveRooms('管理员乙', true);
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('B13-B1');
  });
});

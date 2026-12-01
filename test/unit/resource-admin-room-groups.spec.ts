import { BadRequestException, NotFoundException } from '@nestjs/common';
import { inArray } from 'drizzle-orm';

import type { AuditService } from '@server/modules/audit/audit.service';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { ResourceAdminService } from '@server/modules/staff/resource-admin.service';

import { fake } from '../helpers/test-doubles';

/**
 * drizzle-orm 的 CJS 出口是只读 getter（jest.spyOn 写不进去），所以只对 `inArray`
 * 做部分替换：其余绑定（sql / eq / and …）保持真实实现，删除条件仍按真实语义构造，
 * 测试只借 mock 记录「删除条件圈了哪些组名」。
 */
jest.mock('drizzle-orm', () => ({
  ...jest.requireActual('drizzle-orm'),
  inArray: jest.fn(),
}));

const actualInArray = jest.requireActual('drizzle-orm').inArray as typeof inArray;
const inArrayMock = inArray as unknown as jest.Mock;

/**
 * 缝 3：资源管理服务的绑定写入（spec「Testing Decisions」钉住的既有范式、新文件）。
 *
 * 「整存整取」是行为契约：一次提交完整组集合，与库内现值差量同步——
 * 只插新增的行、只删移除的行、无差量时什么都不发生（幂等）、变更写审计。
 * fake db 手法同 staff-admin.spec（链式替身 + FIFO selects）。
 */

/** 链式替身：中间方法透传，`limit` / `orderBy` / `groupBy` 与 `await` 都落回给定结果 */
function selectChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  const pass = () => chain;
  Object.assign(chain, {
    from: pass,
    where: pass,
    limit: () => Promise.resolve(result),
    orderBy: () => Promise.resolve(result),
    // 管理端列表的预约计数查询（select … group by room_id）也落回同一结果集
    groupBy: () => Promise.resolve(result),
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(result).then(resolve),
  });
  return chain;
}

function makeService(input: {
  /** 每次 select() 按序消费一个结果集（房间存在性 → 绑定现值 → …） */
  selects?: unknown[][];
  /** 数仓缓存视图的替身返回值（getRoomGroupOptions 用） */
  warehouse?: { map: Record<string, string>; available: boolean };
}): {
  service: ResourceAdminService;
  audit: { record: jest.Mock };
  insertValues: jest.Mock;
  deleteWhere: jest.Mock;
  groupOptions: jest.Mock;
} {
  const selects = [...(input.selects ?? [])];
  const insertValues = jest.fn(() => Promise.resolve([]));
  const deleteWhere = jest.fn(() => Promise.resolve([]));
  const db = {
    select: jest.fn(() => selectChain(selects.shift() ?? [])),
    insert: jest.fn(() => ({ values: insertValues })),
    delete: jest.fn(() => ({ where: deleteWhere })),
  };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const warehouse = input.warehouse ?? { map: {}, available: true };
  const groupOptions = jest.fn().mockResolvedValue({
    map: new Map(Object.entries(warehouse.map)),
    available: warehouse.available,
  });

  const service = new ResourceAdminService(
    fake(db),
    audit as unknown as AuditService,
    { getOperatorGroupMembersCached: groupOptions } as unknown as ExternalStreamerService,
  );
  return { service, audit, insertValues, deleteWhere, groupOptions };
}

const ACTOR = { userId: 'u-admin', userName: '管理员' };

beforeEach(() => {
  // 透传真实实现：服务端构造条件的语义不变，测试只读「圈了哪些组名」
  inArrayMock.mockReset();
  inArrayMock.mockImplementation(
    (...args: Parameters<typeof actualInArray>) => actualInArray(...args),
  );
});

describe('资源管理 — 直播间绑定组整存整取（缝3）', () => {
  it('新增：库内无绑定 → 只插新集合，不动删除，审计携带完整集合', async () => {
    const { service, audit, insertValues, deleteWhere } = makeService({
      selects: [[{ id: 'room-1' }]], // 房间存在性
    });

    const res = await service.setRoomGroups(
      { roomId: 'room-1', groups: ['组长甲组', '赵一组'] },
      ACTOR,
    );

    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(insertValues.mock.calls[0][0]).toEqual([
      { roomId: 'room-1', groupName: '组长甲组' },
      { roomId: 'room-1', groupName: '赵一组' },
    ]);
    expect(deleteWhere).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'room-1',
        action: 'resource.update',
        afterState: { action: 'roomGroups', groups: ['组长甲组', '赵一组'] },
      }),
    );
    expect(res.id).toBe('room-1');
  });

  it('移除：现值 [A,B] 提交 [B,C] → 只插 C、只删 A（不重写未变行），且先插后删', async () => {
    const { service, audit, insertValues, deleteWhere } = makeService({
      selects: [
        [{ id: 'room-1' }], // 房间存在性
        [{ groupName: 'A' }, { groupName: 'B' }], // 绑定现值
      ],
    });

    const res = await service.setRoomGroups(
      { roomId: 'room-1', groups: ['B', 'C'] },
      ACTOR,
    );

    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(insertValues.mock.calls[0][0]).toEqual([
      { roomId: 'room-1', groupName: 'C' },
    ]);
    expect(deleteWhere).toHaveBeenCalledTimes(1);
    // 删除条件只圈被移除的组名（inArray 第二参），绝不能全量重写
    expect(inArrayMock.mock.calls[0]?.[1]).toEqual(['A']);
    // 先插后删：任何时刻绑定集合 ⊇ 目标集合，不出现「该可约的组短暂缺失」的空窗
    expect(insertValues.mock.invocationCallOrder[0]).toBeLessThan(
      deleteWhere.mock.invocationCallOrder[0],
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: { action: 'roomGroups', groups: ['B', 'C'] },
      }),
    );
    expect(res.id).toBe('room-1');
  });

  it('幂等：重复提交相同集合（顺序不同）→ 不插不删不审计', async () => {
    const { service, audit, insertValues, deleteWhere } = makeService({
      selects: [
        [{ id: 'room-1' }],
        [{ groupName: 'B' }, { groupName: 'A' }],
      ],
    });

    const res = await service.setRoomGroups(
      { roomId: 'room-1', groups: ['A', 'B'] },
      ACTOR,
    );

    expect(insertValues).not.toHaveBeenCalled();
    expect(deleteWhere).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(res.id).toBe('room-1');
  });

  it('清空：提交空数组 → 删光该房间绑定，审计记空集合（= 不限制）', async () => {
    const { service, audit, insertValues, deleteWhere } = makeService({
      selects: [
        [{ id: 'room-1' }],
        [{ groupName: 'A' }, { groupName: 'B' }],
      ],
    });

    await service.setRoomGroups({ roomId: 'room-1', groups: [] }, ACTOR);

    expect(insertValues).not.toHaveBeenCalled();
    expect(deleteWhere).toHaveBeenCalledTimes(1);
    expect(inArrayMock.mock.calls[0]?.[1]).toEqual(['A', 'B']);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: { action: 'roomGroups', groups: [] },
      }),
    );
  });

  it('房间不存在 → 404，不写库不审计', async () => {
    const { service, audit, insertValues, deleteWhere } = makeService({
      selects: [[]], // 房间存在性查询落空
    });

    await expect(
      service.setRoomGroups({ roomId: 'room-404', groups: ['A'] }, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(insertValues).not.toHaveBeenCalled();
    expect(deleteWhere).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('组名归一化：trim 与去重后再差量（重复值不会撞唯一约束）', async () => {
    const { service, audit, insertValues } = makeService({
      selects: [
        [{ id: 'room-1' }],
        [{ groupName: '组长甲组' }],
      ],
    });

    await service.setRoomGroups(
      { roomId: 'room-1', groups: [' 组长甲组 ', '组长甲组', '新组'] },
      ACTOR,
    );

    // 库内已有「组长甲组」：trim 后与现值相同 → 只插真正新增的「新组」
    expect(insertValues.mock.calls[0][0]).toEqual([
      { roomId: 'room-1', groupName: '新组' },
    ]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: { action: 'roomGroups', groups: ['组长甲组', '新组'] },
      }),
    );
  });

  it('组名超长（> varchar(100) 上限）→ 400，不写库', async () => {
    const { service, insertValues, deleteWhere } = makeService({
      selects: [[{ id: 'room-1' }]],
    });

    await expect(
      service.setRoomGroups(
        { roomId: 'room-1', groups: ['组'.repeat(101)] },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(insertValues).not.toHaveBeenCalled();
    expect(deleteWhere).not.toHaveBeenCalled();
  });
});

describe('资源管理 — 管理端列表附带绑定组', () => {
  it('直播间行附 roomGroups（已停用房间照常返回），化妆间行不出现范围字段', async () => {
    const { service } = makeService({
      selects: [
        [
          { id: 'room-1', name: 'A5', floor: '5F', sortOrder: 0, active: true },
          { id: 'room-2', name: 'A6', floor: null, sortOrder: 1, active: false },
        ],
        [{ id: 'mk-1', name: '化妆间1', sortOrder: 0, active: true }],
        [{ roomId: 'room-2', groupName: '组长甲组' }],
      ],
    });

    const res = await service.list();

    expect(res.liveRooms[0].roomGroups).toEqual([]);
    // 已停用的房间绑定照常返回：绑定跟随房间存在，不随停用消失
    expect(res.liveRooms[1].roomGroups).toEqual(['组长甲组']);
    expect('roomGroups' in res.makeupRooms[0]).toBe(false);
  });
});

describe('资源管理 — 组选项（数仓组名去重）', () => {
  it('组名去重排序，available 透传', async () => {
    const { service, groupOptions } = makeService({
      warehouse: {
        map: { '运营甲': '赵一组', '运营乙': '组长甲组', '运营丙': '赵一组' },
        available: true,
      },
    });

    const res = await service.getRoomGroupOptions();

    expect(groupOptions).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ groups: ['赵一组', '组长甲组'], available: true });
  });

  it('数仓不可用 → groups 恒为空且 available=false（调用方据此禁用配置）', async () => {
    const { service } = makeService({
      warehouse: { map: {}, available: false },
    });

    const res = await service.getRoomGroupOptions();

    expect(res).toEqual({ groups: [], available: false });
  });
});

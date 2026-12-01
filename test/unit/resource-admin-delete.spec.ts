import { BadRequestException, NotFoundException } from '@nestjs/common';

import { liveRoom, makeupRoom, roomGroupBinding } from '@server/database/schema';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { ResourceAdminService } from '@server/modules/staff/resource-admin.service';

import { fake } from '../helpers/test-doubles';

/**
 * 资源删除与重命名（缝 3 同款范式、新文件；fake db 手法同
 * resource-admin-room-groups.spec 的链式替身 + FIFO selects）。
 *
 * 删除是行为契约：**零引用**才允许硬删（有预约或维保记录返回 400 并提示改用停用——
 * 预约侧被外键挡住，维保记录虽无外键但同属历史）；直播间删除先清绑定组行再删房间行
 * （外键顺序）；变更写 resource.update 审计。重命名走 upsert 带 id 的更新路径。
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
    groupBy: () => Promise.resolve(result),
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(result).then(resolve),
  });
  return chain;
}

function makeService(input: { selects?: unknown[][] } = {}): {
  service: ResourceAdminService;
  audit: { record: jest.Mock };
  deleteTables: unknown[];
  deleteWhere: jest.Mock;
  updateSet: jest.Mock;
  updateReturning: jest.Mock;
} {
  const selects = [...(input.selects ?? [])];
  const deleteTables: unknown[] = [];
  const deleteWhere = jest.fn(() => Promise.resolve([]));
  const updateReturning = jest.fn(() => Promise.resolve([{ id: 'room-1' }]));
  const updateWhere = jest.fn(() => ({ returning: updateReturning }));
  const updateSet = jest.fn(() => ({ where: updateWhere }));
  const db = {
    select: jest.fn(() => selectChain(selects.shift() ?? [])),
    delete: jest.fn((table: unknown) => {
      deleteTables.push(table);
      return { where: deleteWhere };
    }),
    update: jest.fn(() => ({ set: updateSet })),
  };
  const audit = { record: jest.fn().mockResolvedValue({}) };

  const service = new ResourceAdminService(
    fake(db),
    audit as unknown as AuditService,
    {} as unknown as ExternalStreamerService,
  );
  return {
    service,
    audit,
    deleteTables,
    deleteWhere,
    updateSet,
    updateReturning,
  };
}

const ACTOR = { userId: 'u-admin', userName: '管理员' };

describe('资源管理 — 硬删直播间', () => {
  it('零引用（无预约、无维保）：先删绑定组行、再删房间行（外键顺序），审计记 delete + 原名', async () => {
    const { service, audit, deleteTables, deleteWhere } = makeService({
      selects: [
        [{ id: 'room-1', name: 'A5' }], // 房间存在性
        [{ total: 0 }], // 预约计数
        [{ total: 0 }], // 维保计数
      ],
    });

    const res = await service.delete({ kind: 'live', id: 'room-1' }, ACTOR);

    expect(res).toEqual({ id: 'room-1', message: '已删除' });
    // 先绑定（纯配置）后房间，顺序由外键决定
    expect(deleteTables).toEqual([roomGroupBinding, liveRoom]);
    expect(deleteWhere).toHaveBeenCalledTimes(2);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'room-1',
        action: 'resource.update',
        afterState: { action: 'delete', name: 'A5' },
      }),
    );
  });

  it('有预约记录（含已取消的历史）→ 软删除：置 active=false 与 deletedAt、清绑定组、不删房间行、审计记 soft_delete', async () => {
    const { service, audit, deleteTables, deleteWhere, updateSet } = makeService({
      selects: [
        [{ id: 'room-1', name: 'A5' }],
        [{ total: 3 }], // 预约计数 > 0
        [{ total: 0 }],
      ],
    });

    const res = await service.delete({ kind: 'live', id: 'room-1' }, ACTOR);

    expect(res).toEqual({ id: 'room-1', message: '已移除（历史数据已保留）' });
    expect(deleteTables).toEqual([roomGroupBinding]);
    expect(deleteWhere).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        active: false,
        deletedAt: expect.any(Date),
      }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'room-1',
        action: 'resource.update',
        afterState: { action: 'soft_delete', name: 'A5', referenceCount: 3 },
      }),
    );
  });

  it('仅有维保记录（无外键的 varchar 引用）→ 走软删除，不会留下孤儿维保行', async () => {
    const { service, audit, deleteTables, updateSet } = makeService({
      selects: [
        [{ id: 'room-1', name: 'A5' }],
        [{ total: 0 }],
        [{ total: 2 }], // 维保计数 > 0
      ],
    });

    const res = await service.delete({ kind: 'live', id: 'room-1' }, ACTOR);

    expect(res).toEqual({ id: 'room-1', message: '已移除（历史数据已保留）' });
    expect(deleteTables).toEqual([roomGroupBinding]);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ active: false, deletedAt: expect.any(Date) }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: { action: 'soft_delete', name: 'A5', referenceCount: 2 },
      }),
    );
  });

  it('房间不存在 → 404，不写库不审计', async () => {
    const { service, audit, deleteWhere } = makeService({
      selects: [[]], // 房间存在性查询落空
    });

    await expect(
      service.delete({ kind: 'live', id: 'room-404' }, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(deleteWhere).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('资源管理 — 硬删化妆间', () => {
  it('零引用：直接删房间行（无绑定表可清），审计记 delete', async () => {
    const { service, audit, deleteTables, deleteWhere } = makeService({
      selects: [
        [{ id: 'mk-1', name: '化妆间1' }],
        [{ total: 0 }],
        [{ total: 0 }],
      ],
    });

    const res = await service.delete({ kind: 'makeup', id: 'mk-1' }, ACTOR);

    expect(res).toEqual({ id: 'mk-1', message: '已删除' });
    // 化妆间不做范围绑定（spec 裁定）：只有房间行本身
    expect(deleteTables).toEqual([makeupRoom]);
    expect(deleteWhere).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: { action: 'delete', name: '化妆间1' },
      }),
    );
  });

  it('已有预约记录 → 软删除：置 active=false 与 deletedAt，不物理删行', async () => {
    const { service, audit, deleteTables, deleteWhere, updateSet } = makeService({
      selects: [
        [{ id: 'mk-1', name: '化妆间1' }],
        [{ total: 2 }],
        [{ total: 0 }],
      ],
    });

    const res = await service.delete({ kind: 'makeup', id: 'mk-1' }, ACTOR);

    expect(res).toEqual({ id: 'mk-1', message: '已移除（历史数据已保留）' });
    expect(deleteWhere).not.toHaveBeenCalled();
    expect(deleteTables).toHaveLength(0);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ active: false, deletedAt: expect.any(Date) }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: { action: 'soft_delete', name: '化妆间1', referenceCount: 2 },
      }),
    );
  });
});

describe('资源管理 — 重命名（upsert 带 id 的更新路径）', () => {
  it('直播间：更新名称与楼层，审计记 update', async () => {
    const { service, audit, updateSet, updateReturning } = makeService();

    const res = await service.upsert(
      { kind: 'live', id: 'room-1', name: 'A5-改', floor: '2F' },
      ACTOR,
    );

    expect(res).toEqual({ id: 'room-1', message: '已更新' });
    expect(updateSet.mock.calls[0][0]).toEqual(
      expect.objectContaining({ name: 'A5-改', floor: '2F' }),
    );
    expect(updateReturning).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'room-1',
        afterState: { action: 'update', name: 'A5-改', floor: '2F' },
      }),
    );
  });

  it('化妆间：更新只动名称，set 载荷不出现 floor 键（数据模型无此列）', async () => {
    const { service, updateSet } = makeService();

    await service.upsert(
      { kind: 'makeup', id: 'room-1', name: '化妆间1-改', floor: '5F' },
      ACTOR,
    );

    expect(updateSet.mock.calls[0][0]).toEqual(
      expect.objectContaining({ name: '化妆间1-改' }),
    );
    expect(updateSet.mock.calls[0][0]).not.toHaveProperty('floor');
  });

  it('目标不存在 → 404', async () => {
    const { service, updateReturning } = makeService();
    updateReturning.mockResolvedValue([] as unknown as [{ id: string }]);

    await expect(
      service.upsert({ kind: 'live', id: 'room-404', name: '无名' }, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('资源管理 — 引用计数串表隔离与启停用', () => {
  it('list(): loadReferenceCounts 仅计入 live/makeup 维保，忽略 debug/artist 维保行', async () => {
    const { service } = makeService({
      selects: [
        [{ id: 'room-1', name: 'A5', floor: '2F', sortOrder: 0, active: true }], // liveRoom
        [{ id: 'mk-1', name: '化妆间1', sortOrder: 0, active: true }], // makeupRoom
        [], // roomGroupBinding
        [{ roomId: 'room-1', total: 1 }], // liveBooking
        [{ roomId: 'mk-1', total: 2 }], // makeupBooking
        [
          { roomType: 'live', roomId: 'room-1', total: 3 },
          { roomType: 'makeup', roomId: 'mk-1', total: 4 },
          // 刻意使用与 room-1 同 id 的 debug / artist 维保行，验证不会串入 live
          { roomType: 'debug', roomId: 'room-1', total: 99 },
          { roomType: 'artist', roomId: 'room-1', total: 88 },
        ], // roomMaintenance
      ],
    });

    const res = await service.list();
    expect(res.liveRooms[0]?.referenceCount).toBe(4); // 1 + 3，不含 99/88
    expect(res.makeupRooms[0]?.referenceCount).toBe(6); // 2 + 4
  });

  it('setActive(): 直播间与化妆间走统一逻辑且不存在时返回对应 404 文案', async () => {
    const { service, updateReturning } = makeService();
    const res = await service.setActive(
      { kind: 'makeup', id: 'mk-1', active: false },
      ACTOR,
    );
    expect(res).toEqual({ id: 'room-1', message: '已停用' });

    updateReturning.mockResolvedValue([] as unknown as [{ id: string }]);
    await expect(
      service.setActive({ kind: 'makeup', id: 'mk-404', active: true }, ACTOR),
    ).rejects.toThrow('化妆间不存在');
  });
});


import { StaffAdminService } from '@server/modules/staff/staff-admin.service';
import type { StaffRegistryService } from '@server/modules/staff/staff-registry.service';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import { releaseDebugBookingsOfTechnician } from '@server/common/debug-booking-invalidation';

import { fake } from '../helpers/test-doubles';
// 释放通路自身的行为由 `debug-booking-release-wiring.spec.ts` 用真服务覆盖；
// 这里只断言**触发点接线**：谁在什么时候调它、以什么参数调、有没有被误调。
jest.mock('@server/common/debug-booking-invalidation', () => ({
  releaseDebugBookingsOfTechnician: jest.fn(),
}));

const releaseMock = releaseDebugBookingsOfTechnician as jest.MockedFunction<
  typeof releaseDebugBookingsOfTechnician
>;

/** 链式替身：所有中间方法透传，`limit` / `orderBy` 与 `await` 都落回给定结果 */
function selectChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  const pass = () => chain;
  Object.assign(chain, {
    from: pass,
    where: pass,
    innerJoin: pass,
    limit: () => Promise.resolve(result),
    orderBy: () => Promise.resolve(result),
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(result).then(resolve),
  });
  return chain;
}

function updateChain(result: unknown[] | Error, onSet?: (patch: Record<string, unknown>) => void) {
  const chain: Record<string, unknown> = {};
  const pass = () => chain;
  const resolveOrReject = () =>
    result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  Object.assign(chain, {
    set: (patch: Record<string, unknown>) => {
      onSet?.(patch);
      return chain;
    },
    where: pass,
    returning: resolveOrReject,
    then: (
      resolve: (value: unknown[]) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => resolveOrReject().then(resolve, reject),
  });
  return chain;
}

function makeService(input: {
  selects: unknown[][];
  updates?: Array<unknown[] | Error>;
}): {
  service: StaffAdminService;
  audit: { record: jest.Mock };
  refresh: jest.Mock;
  updatePatches: Array<Record<string, unknown>>;
  insertUpserts: Array<{ values: Record<string, unknown>; set: Record<string, unknown> }>;
} {
  const selects = [...input.selects];
  const updates = [...(input.updates ?? [])];
  const updatePatches: Array<Record<string, unknown>> = [];
  const insertUpserts: Array<{ values: Record<string, unknown>; set: Record<string, unknown> }> = [];
  const db = {
    select: jest.fn(() => selectChain(selects.shift() ?? [])),
    update: jest.fn(() =>
      updateChain(updates.shift() ?? [{ id: 'staff-1' }], (patch) => {
        updatePatches.push(patch);
      }),
    ),
    insert: jest.fn(() => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: (opts: { set: Record<string, unknown> }) => {
          insertUpserts.push({ values, set: opts.set });
          return Promise.resolve([]);
        },
        then: (resolve: (value: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
      }),
    })),
  };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const refresh = jest.fn().mockResolvedValue(undefined);

  const service = new StaffAdminService(
    fake(db),
    audit as unknown as AuditService,
    {} as OutboxService,
    { refresh } as unknown as StaffRegistryService,
  );
  return { service, audit, refresh, updatePatches, insertUpserts };
}

const ACTOR = { userId: 'u-admin', userName: '管理员' };

const staffRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'staff-1',
  name: '调试师甲',
  status: 'active',
  openId: null,
  reviewedAt: new Date('2026-09-01T00:00:00Z'),
  ...overrides,
});

describe('名册管理 — 停用调试师即释放未来预约', () => {
  beforeEach(() => {
    releaseMock.mockReset();
    releaseMock.mockResolvedValue([]);
  });

  it('停用 debug_technician 角色（人员仍在职）→ 触发释放，并通过 onConflictDoUpdate 原子更新', async () => {
    const { service, insertUpserts, refresh } = makeService({
      selects: [
        [staffRow()], // requireStaff
        [{ active: true, domainCode: 'debug_a', weekendRotation: true }], // findRoleRow
      ],
      updates: [[]], // applyReviewedAt 已处理过
    });
    releaseMock.mockResolvedValue([
      {
        id: 'bk-1',
        bookingDate: '2026-09-26',
        slotName: '第1档 15:00-16:00',
        streamerNickname: '小鱼',
        operatorName: '赵一',
      },
    ]);

    const res = await service.setStaffRole(
      'staff-1',
      { role: 'debug_technician', active: false },
      ACTOR,
    );

    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(releaseMock.mock.calls[0][1]).toMatchObject({
      technicianId: 'debug_a',
      actor: ACTOR,
    });
    expect(insertUpserts).toHaveLength(1);
    expect(insertUpserts[0].set).toMatchObject({ active: false, domainCode: 'debug_a' });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(res.releasedBookingCount).toBe(1);
    // 释放条数必须在回执里可见——这是「先停角色、后清预约」的唯一证据
    expect(res.message).toContain('释放未来调试预约 1 条');
  });

  it('停用**人员**（其角色生效中）→ 同样触发释放，并一并清空 artistSlots（方案 2A）', async () => {
    const { service, updatePatches, audit } = makeService({
      selects: [
        [staffRow({ artistSlots: '妆造师A' })], // requireStaff
        [{ domainCode: 'debug_a' }], // debugDomainCodesOf
      ],
      updates: [[{ id: 'staff-1' }], []], // 主更新 + applyReviewedAt
    });
    releaseMock.mockResolvedValue([]);

    await service.setStaffStatus('staff-1', { status: 'disabled' }, ACTOR);

    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(releaseMock.mock.calls[0][1]).toMatchObject({ technicianId: 'debug_a' });
    expect(updatePatches[0]).toMatchObject({ status: 'disabled', artistSlots: null });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        beforeState: { status: 'active', artistSlots: '妆造师A' },
        afterState: { status: 'disabled', artistSlots: null },
      }),
    );
  });

  it('恢复在职**不**释放任何预约，且不改写 artistSlots', async () => {
    const { service, updatePatches } = makeService({
      selects: [[staffRow({ status: 'disabled' })]],
      updates: [[{ id: 'staff-1' }], []],
    });

    await service.setStaffStatus('staff-1', { status: 'active' }, ACTOR);

    expect(releaseMock).not.toHaveBeenCalled();
    expect(updatePatches[0]).toMatchObject({ status: 'active' });
    expect(updatePatches[0]).not.toHaveProperty('artistSlots');
  });

  it('妆造师停用**不**触发释放（妆造预约不占用妆造师），且审计留痕 artistSlots 清空', async () => {
    const { service, audit, updatePatches } = makeService({
      selects: [
        [staffRow({ artistSlots: '妆造师A' })],
        [{ active: true, domainCode: 'artist_a', weekendRotation: false }],
      ],
      updates: [[{ id: 'staff-1' }], []],
    });

    await service.setStaffRole(
      'staff-1',
      { role: 'makeup_artist', active: false },
      ACTOR,
    );

    expect(releaseMock).not.toHaveBeenCalled();
    expect(updatePatches[0]).toMatchObject({ artistSlots: null });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'staff.role.change',
        beforeState: expect.objectContaining({ artistSlots: '妆造师A' }),
        afterState: expect.objectContaining({ artistSlots: null }),
      }),
    );
  });

  it('角色本来就是停用的 → 不重复释放（幂等）', async () => {
    const { service } = makeService({
      selects: [
        [staffRow()],
        [{ active: false, domainCode: 'debug_a', weekendRotation: true }],
      ],
      updates: [[]],
    });

    await service.setStaffRole(
      'staff-1',
      { role: 'debug_technician', active: false },
      ACTOR,
    );

    expect(releaseMock).not.toHaveBeenCalled();
  });
});

describe('名册管理 — 调试师角色授予不再校验轮值组人数', () => {
  beforeEach(() => {
    releaseMock.mockReset();
    releaseMock.mockResolvedValue([]);
  });

  it('轮值组已有 2 人时，第 3 人加入仍放行（周六轮值已下线）', async () => {
    const { service } = makeService({
      selects: [
        [staffRow()],
        [null], // findRoleRow：尚未有该角色
      ],
      updates: [[]],
    });

    const res = await service.setStaffRole(
      'staff-1',
      { role: 'debug_technician', active: true, weekendRotation: true },
      ACTOR,
    );
    expect(res.message).toContain('已授予');
  });
});

describe('名册管理 — 「待分配」与快照刷新', () => {
  it('首次处理某人时写入 reviewed_at，并刷新快照', async () => {
    const { service, audit, refresh } = makeService({
      selects: [[staffRow({ reviewedAt: null })]], // markReviewed → requireStaff
      updates: [[{ id: 'staff-1' }]], // applyReviewedAt 写命中
    });

    const res = await service.markReviewed('staff-1', ACTOR);

    expect(res.message).toContain('已标记为已处理');
    expect(refresh).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ bookingId: 'staff-1', action: 'staff.update' }),
    );
  });

  it('已处理过的人不重复写 reviewed_at，但仍刷新快照', async () => {
    const { service, audit, refresh } = makeService({
      selects: [[staffRow({ reviewedAt: new Date('2026-09-01') })]],
      updates: [[]], // 未命中（IS NULL 条件不成立）
    });

    const res = await service.markReviewed('staff-1', ACTOR);

    expect(res.message).toContain('此前已被处理过');
    // 快照刷新不能因为「已处理」而短路——否则改角色会看起来没生效
    expect(refresh).toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('后置 applyReviewedAt 抛错时，finally 仍保证执行 registry.refresh()', async () => {
    const { service, refresh } = makeService({
      selects: [[staffRow({ status: 'disabled' })]],
      updates: [[{ id: 'staff-1' }], new Error('transient db blip')],
    });

    await expect(
      service.setStaffStatus('staff-1', { status: 'active' }, ACTOR),
    ).rejects.toThrow('transient db blip');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('markReviewed 的 applyReviewedAt 抛错时，finally 仍保证执行 registry.refresh()', async () => {
    const { service, refresh } = makeService({
      selects: [[staffRow({ reviewedAt: null })]],
      updates: [new Error('review db blip')],
    });

    await expect(service.markReviewed('staff-1', ACTOR)).rejects.toThrow('review db blip');
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

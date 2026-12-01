import {
  buildStaffRecords,
  listDebugRoster,
  replaceStaffSnapshot,
  resetStaffSnapshotForTests,
  resolveDebugTechnicianName,
  resolveStaffByUserId,
} from '@server/common/staff-registry';
import { StaffRegistryService } from '@server/modules/staff/staff-registry.service';
import { releaseDebugBookingsOfTechnician } from '@server/common/debug-booking-invalidation';
import { OutboxService } from '@server/modules/notification/outbox.service';
import type { AuditService } from '@server/modules/audit/audit.service';
import { staff, staffRole } from '@server/database/schema';
import { fake } from '../helpers/test-doubles';

describe('staff-registry 快照语义（在职 vs 历史 & fail-closed）', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
  });

  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  it('快照未就绪时 fail-closed 返回空集合，不抛错', () => {
    expect(listDebugRoster()).toEqual([]);
    expect(resolveStaffByUserId('u-1')).toBeNull();
    expect(resolveDebugTechnicianName('debug_a')).toBeNull();
  });

  it('停用调试师从在岗名册移除，但历史解析仍保留其姓名', () => {
    const records = buildStaffRecords(
      [
        {
          id: 's-active',
          userId: 'u-a',
          name: '在岗调试师',
          openId: null,
          artistSlots: null,
          status: 'active',
          reviewedAt: new Date('2026-09-01T00:00:00Z'),
        },
        {
          id: 's-disabled',
          userId: 'u-b',
          name: '离岗调试师',
          openId: null,
          artistSlots: null,
          status: 'disabled',
          reviewedAt: new Date('2026-09-01T00:00:00Z'),
        },
      ],
      [
        {
          staffId: 's-active',
          role: 'debug_technician',
          active: true,
          domainCode: 'debug_a',
          weekendRotation: false,
        },
        {
          staffId: 's-disabled',
          role: 'debug_technician',
          active: true,
          domainCode: 'debug_b',
          weekendRotation: false,
        },
        // 脏角色应被丢弃
        {
          staffId: 's-active',
          role: 'unknown_role',
          active: true,
          domainCode: null,
          weekendRotation: false,
        },
      ],
    );
    replaceStaffSnapshot(records);

    expect(listDebugRoster().map((t) => t.id)).toEqual(['debug_a']);
    expect(resolveDebugTechnicianName('debug_b')).toBe('离岗调试师');
    expect(resolveStaffByUserId('u-a')?.roles.map((r) => r.role)).toEqual([
      'debug_technician',
    ]);
  });
});

describe('StaffRegistryService.ensureRegistered — 首登零角色自愈与已审阅防误恢复（方案 3）', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
  });

  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  function makeRegistryDb(input: {
    staffRows: Array<Record<string, unknown>>;
    roleRows: Array<Record<string, unknown>>;
    failRoleInsertOnce?: boolean;
  }) {
    let failRoleInsert = Boolean(input.failRoleInsertOnce);
    const insertedTables: unknown[] = [];

    const db = {
      select: jest.fn(() => ({
        from: (table: unknown) => {
          const rows = table === staffRole ? input.roleRows : input.staffRows;
          return {
            where: () => ({
              limit: () => Promise.resolve(rows.slice(0, 1)),
            }),
            then: (resolve: (value: unknown[]) => unknown) =>
              Promise.resolve(rows).then(resolve),
          };
        },
      })),
      insert: jest.fn((table: unknown) => ({
        values: (val: Record<string, unknown>) => ({
          onConflictDoNothing: async () => {
            if (table === staffRole && failRoleInsert) {
              failRoleInsert = false;
              throw new Error('role insert transient failure');
            }
            insertedTables.push(table);
            if (table === staff && input.staffRows.length === 0) {
              input.staffRows.push({
                id: 's-new',
                userId: val.userId,
                name: val.name,
                openId: null,
                artistSlots: null,
                status: 'active',
                reviewedAt: null,
              });
            }
            if (table === staffRole) {
              input.roleRows.push({
                staffId: val.staffId,
                role: val.role,
                active: true,
                domainCode: null,
                weekendRotation: false,
              });
            }
            return [];
          },
        }),
      })),
      update: jest.fn(() => ({
        set: () => ({
          where: () => Promise.resolve([]),
        }),
      })),
    };
    return { db, insertedTables };
  }

  it('首登建档时写角色失败、60s 重载落入零角色快照后，下次登录自动自愈补回 operator', async () => {
    const state = {
      staffRows: [] as Array<Record<string, unknown>>,
      roleRows: [] as Array<Record<string, unknown>>,
    };
    const { db, insertedTables } = makeRegistryDb({
      ...state,
      failRoleInsertOnce: true,
    });
    const service = new StaffRegistryService(fake(db));

    // 第 1 次首登：写 staff 成功、写 staff_role 失败
    await service.ensureRegistered('u-new', '新运营');
    expect(state.staffRows).toHaveLength(1);
    expect(state.roleRows).toHaveLength(0);

    // 模拟 60s 兜底重载把半截行（reviewedAt=null, roles=[]）刷进内存快照
    await service.refresh();
    expect(resolveStaffByUserId('u-new')?.roles).toEqual([]);

    // 第 2 次登录：识别到 reviewedAt===null && roles.length===0，自动补回 operator
    await service.ensureRegistered('u-new', '新运营');
    expect(insertedTables).toContain(staffRole);
    expect(resolveStaffByUserId('u-new')?.roles.map((r) => r.role)).toEqual([
      'operator',
    ]);
  });

  it('管理员已审阅（reviewedAt 非空）且主动清空全部角色时，绝不自动恢复 operator', async () => {
    const state = {
      staffRows: [
        {
          id: 's-reviewed',
          userId: 'u-stripped',
          name: '被清权限人员',
          openId: null,
          artistSlots: null,
          status: 'active',
          reviewedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
      roleRows: [] as Array<Record<string, unknown>>,
    };
    const { db, insertedTables } = makeRegistryDb(state);
    const service = new StaffRegistryService(fake(db));

    await service.refresh();
    expect(resolveStaffByUserId('u-stripped')?.roles).toEqual([]);

    await service.ensureRegistered('u-stripped', '被清权限人员');
    expect(insertedTables).toHaveLength(0);
    expect(resolveStaffByUserId('u-stripped')?.roles).toEqual([]);
  });
});

describe('releaseDebugBookingsOfTechnician — 调试师停用自动取消通知文案与幂等键', () => {
  it('取消未来预约后，发送「因调试师变动已自动取消」文案（不再误说仍有效）与独立幂等键', async () => {
    const enqueue = jest.fn(async () => ({ inserted: true }));
    const outbox = fake<OutboxService>({
      enqueue,
      enqueueText: OutboxService.prototype.enqueueText,
    });
    const audit = fake<AuditService>({ record: jest.fn(async () => ({})) });

    const candidate = {
      id: 'dbg-future-1',
      bookingDate: '2030-10-01',
      slotIndex: 3,
      slotName: '第3档 17:00-18:00',
      streamerNickname: '小鱼',
      // 名单内运营，确保进入出箱通知分支
      operatorName: '赵一',
    };
    const db = {
      select: jest.fn(() => ({
        from: () => ({
          where: () => Promise.resolve([candidate]),
        }),
      })),
      update: jest.fn(() => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve([{ id: candidate.id }]),
          }),
        }),
      })),
    };

    const released = await releaseDebugBookingsOfTechnician(
      { db: fake(db), auditService: audit, outboxService: outbox },
      {
        technicianId: 'debug_a',
        reason: '调试师已停用',
        actor: { userId: 'u-admin', userName: '管理员' },
        nowMs: new Date('2030-09-30T10:00:00+08:00').getTime(),
      },
    );

    expect(released).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [topic, payload, opts] = enqueue.mock.calls[0] as unknown as [
      string,
      { text: string },
      { idempotencyKey: string; relatedBookingId: string },
    ];
    expect(topic).toBe('feishu.openapi_text');
    expect(payload.text).toContain('因调试师变动已自动取消');
    expect(payload.text).toContain('请重新预约其他调试师的档期');
    expect(payload.text).not.toContain('本场调试仍有效');
    expect(opts).toEqual({
      idempotencyKey: 'debug_booking_technician_released:dbg-future-1',
      relatedBookingId: 'dbg-future-1',
    });
  });
});

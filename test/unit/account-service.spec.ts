import { BadRequestException } from '@nestjs/common';
import { AccountService } from '@server/modules/auth/account.service';
import { localAccount, staff, staffRole } from '@server/database/schema';
import type { PostgresJsDatabase } from '@server/platform';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { StaffRegistryService } from '@server/modules/staff/staff-registry.service';
import type { StaffAdminService } from '@server/modules/staff/staff-admin.service';

interface RecordedInsert {
  table: unknown;
  values: Record<string, unknown>;
}

function createFakeDb(options: {
  duplicateUsers?: Array<{ userId: string }>;
  staffByUserId?: Array<{ id: string; status: string }>;
  updatedAccount?: { userId: string; status: string };
} = {}) {
  const inserts: RecordedInsert[] = [];
  let createdUserId = 'generated-user-id';

  const makeSelectChain = () => {
    let targetTable: unknown;
    const chain = {
      from: jest.fn((table: unknown) => {
        targetTable = table;
        return chain;
      }),
      where: jest.fn(() => chain),
      limit: jest.fn(async () => {
        if (targetTable === staff) {
          return options.staffByUserId ?? [];
        }
        return options.duplicateUsers ?? [];
      }),
    };
    return chain;
  };

  const makeInsertChain = (table: unknown) => ({
    values: jest.fn((values: Record<string, unknown>) => {
      inserts.push({ table, values });
      if (table === localAccount && typeof values.userId === 'string') {
        createdUserId = values.userId;
      }
      const afterValues = {
        returning: jest.fn(async () => {
          if (table === localAccount) {
            return [
              {
                userId: createdUserId,
                username: values.username,
                displayName: values.displayName,
              },
            ];
          }
          if (table === staff) {
            return [{ id: 'staff-row-1' }];
          }
          return [];
        }),
        onConflictDoNothing: jest.fn(() => ({
          returning: jest.fn(async () => {
            if (table === staff) {
              return [{ id: 'staff-row-1' }];
            }
            return [];
          }),
        })),
      };
      return afterValues;
    }),
  });

  const makeUpdateChain = () => ({
    set: jest.fn(() => ({
      where: jest.fn(() => ({
        returning: jest.fn(async () =>
          options.updatedAccount ? [options.updatedAccount] : [],
        ),
      })),
    })),
  });

  const tx = {
    insert: jest.fn((table: unknown) => makeInsertChain(table)),
    select: jest.fn(() => makeSelectChain()),
  };

  const db = {
    select: jest.fn(() => makeSelectChain()),
    insert: jest.fn((table: unknown) => makeInsertChain(table)),
    update: jest.fn(() => makeUpdateChain()),
    transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) =>
      cb(tx),
    ),
  };

  return { db: db as unknown as PostgresJsDatabase, inserts };
}

function createService(db: PostgresJsDatabase) {
  const audit = { record: jest.fn(async () => undefined) };
  const staffRegistry = { refresh: jest.fn(async () => undefined) };
  const staffAdmin = {
    setStaffStatus: jest.fn(async () => ({
      id: 'staff-row-1',
      message: '已停用',
      releasedBookingCount: 2,
    })),
  };
  const service = new AccountService(
    db,
    audit as unknown as AuditService,
    staffRegistry as unknown as StaffRegistryService,
    staffAdmin as unknown as StaffAdminService,
  );
  return { service, audit, staffRegistry, staffAdmin };
}

describe('AccountService（建号入名册并赋权 / OPT-03）', () => {
  it('拒绝通过 initialRoles 授予 admin（守住 ADR-0008）', async () => {
    const { db, inserts } = createFakeDb();
    const { service, staffRegistry } = createService(db);

    await expect(
      service.create(
        {
          username: 'attempt.admin',
          displayName: '越权用户',
          password: 'Valid-Password-123',
          initialRoles: [{ role: 'admin' }],
        },
        'actor-1',
        '管理员',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(inserts).toHaveLength(0);
    expect(staffRegistry.refresh).not.toHaveBeenCalled();
  });

  it('不传 initialRoles 时：同事务建号、入名册(reviewedAt=null)并赋默认 operator', async () => {
    const { db, inserts } = createFakeDb();
    const { service, staffRegistry, audit } = createService(db);

    const created = await service.create(
      {
        username: 'new.operator',
        displayName: '新运营',
        password: 'Valid-Password-123',
      },
      'actor-1',
      '管理员',
    );

    expect(created.username).toBe('new.operator');
    const staffInsert = inserts.find((item) => item.table === staff);
    expect(staffInsert?.values).toMatchObject({
      userId: created.userId,
      name: '新运营',
      status: 'active',
      reviewedAt: null,
    });

    const roleInserts = inserts.filter((item) => item.table === staffRole);
    expect(roleInserts).toHaveLength(1);
    expect(roleInserts[0].values).toMatchObject({
      staffId: 'staff-row-1',
      role: 'operator',
      active: true,
    });
    expect(staffRegistry.refresh).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('传入 debug_technician 时：标记 reviewedAt、自动生成 domainCode 并刷新快照', async () => {
    const { db, inserts } = createFakeDb();
    const { service, staffRegistry } = createService(db);

    await service.create(
      {
        username: 'new.debugger',
        displayName: '新调试师',
        password: 'Valid-Password-123',
        initialRoles: [{ role: 'debug_technician' }],
      },
      'actor-1',
      '管理员',
    );

    const staffInsert = inserts.find((item) => item.table === staff);
    expect(staffInsert?.values.reviewedAt).toBeInstanceOf(Date);

    const roleInserts = inserts.filter((item) => item.table === staffRole);
    expect(roleInserts).toHaveLength(1);
    expect(roleInserts[0].values).toMatchObject({
      role: 'debug_technician',
      active: true,
    });
    expect(typeof roleInserts[0].values.domainCode).toBe('string');
    expect((roleInserts[0].values.domainCode as string).length).toBeGreaterThan(0);
    expect(staffRegistry.refresh).toHaveBeenCalledTimes(1);
  });

  it('显式指定 domainCode 时保留该值', async () => {
    const { db, inserts } = createFakeDb();
    const { service } = createService(db);

    await service.create(
      {
        username: 'named.debugger',
        displayName: '指定调试师',
        password: 'Valid-Password-123',
        initialRoles: [{ role: 'debug_technician', domainCode: 'debug_c' }],
      },
      'actor-1',
      '管理员',
    );

    const roleInsert = inserts.find((item) => item.table === staffRole);
    expect(roleInsert?.values.domainCode).toBe('debug_c');
  });

  it('停用账号且 disableStaff=true 时联动停用名册并透传释放条数', async () => {
    const { db } = createFakeDb({
      updatedAccount: { userId: 'u-1', status: 'disabled' },
      staffByUserId: [{ id: 'staff-row-1', status: 'active' }],
    });
    const { service, staffAdmin } = createService(db);

    const result = await service.setStatus(
      'u-1',
      'disabled',
      'actor-1',
      '管理员',
      { disableStaff: true },
    );

    expect(staffAdmin.setStaffStatus).toHaveBeenCalledWith(
      'staff-row-1',
      { status: 'disabled' },
      { userId: 'actor-1', userName: '管理员' },
    );
    expect(result).toEqual({
      userId: 'u-1',
      status: 'disabled',
      staffDisabled: true,
      releasedBookingCount: 2,
    });
  });
});

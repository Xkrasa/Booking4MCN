import * as path from 'path';
import type { IntegrationSql } from './test-db';

const ORIGINAL_ENV = {
  TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
  TEST_DB_ALLOW: process.env.TEST_DB_ALLOW,
};

const ALL_REQUIRED_TABLES = [
  'live_room',
  'live_booking',
  'makeup_room',
  'makeup_booking',
  'streamer_score',
  'attendance_log',
  'booking_audit_log',
  'notification_outbox',
];

function restoreEnv(): void {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function createSqlClient(
  tableNames: string[] = ALL_REQUIRED_TABLES,
): IntegrationSql {
  return jest
    .fn()
    .mockResolvedValue(
      tableNames.map((table_name) => ({ table_name })),
    ) as unknown as IntegrationSql;
}

function loadTestDb() {
  const migrateMock = jest.fn().mockResolvedValue(undefined);
  const migrationDb = { migrationDb: true };
  const drizzleMock = jest.fn().mockReturnValue(migrationDb);

  jest.doMock('drizzle-orm/postgres-js/migrator', () => ({
    migrate: migrateMock,
  }));
  jest.doMock('drizzle-orm/postgres-js', () => ({ drizzle: drizzleMock }));

  let testDb: typeof import('./test-db');
  jest.isolateModules(() => {
    testDb = require('./test-db') as typeof import('./test-db');
  });

  return { testDb: testDb!, migrateMock, drizzleMock, migrationDb };
}

describe('真实库初始化链', () => {
  afterEach(() => {
    restoreEnv();
    jest.resetModules();
  });

  it('每套 setup 都通过 postgres-js migrator 执行仓库完整迁移，再校验表', async () => {
    process.env.TEST_DATABASE_URL = 'postgres://localhost/booking_test';
    process.env.TEST_DB_ALLOW = 'true';
    const { testDb, migrateMock, drizzleMock, migrationDb } = loadTestDb();
    const sqlClient = createSqlClient();

    await testDb.setupTestDatabase(sqlClient);
    await testDb.setupTestDatabase(sqlClient);

    expect(drizzleMock).toHaveBeenCalledTimes(2);
    expect(drizzleMock).toHaveBeenNthCalledWith(1, sqlClient);
    expect(migrateMock).toHaveBeenCalledTimes(2);
    expect(migrateMock).toHaveBeenNthCalledWith(1, migrationDb, {
      migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
    });
    expect(sqlClient).toHaveBeenCalledTimes(2);
  });

  it('迁移后仍缺表时指向同一 test:integration 自动迁移链', async () => {
    process.env.TEST_DATABASE_URL = 'postgres://localhost/booking_test';
    process.env.TEST_DB_ALLOW = 'true';
    const { testDb, migrateMock } = loadTestDb();

    await expect(testDb.setupTestDatabase(createSqlClient([]))).rejects.toThrow(
      /自动迁移后测试库仍缺少业务表.*npm run test:integration.*drizzle\//,
    );
    expect(migrateMock).toHaveBeenCalledTimes(1);
  });

  it('安全闸门未放行时不执行迁移或表校验', async () => {
    delete process.env.TEST_DATABASE_URL;
    delete process.env.TEST_DB_ALLOW;
    const { testDb, migrateMock, drizzleMock } = loadTestDb();
    const sqlClient = createSqlClient();

    await expect(testDb.setupTestDatabase(sqlClient)).rejects.toThrow(
      '集成用例未启用，不能执行数据库迁移',
    );
    expect(migrateMock).not.toHaveBeenCalled();
    expect(drizzleMock).not.toHaveBeenCalled();
    expect(sqlClient).not.toHaveBeenCalled();
  });
});

import * as path from 'path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { PostgresJsDatabase } from '@server/platform';
import * as schema from '@server/database/schema';
import { evaluateIntegrationGate } from './guard';

/**
 * 集成用例的真实数据库接缝（票 13，版本化迁移由票 12 接入）。
 *
 * 设计约束（都是踩过的坑）：
 * 1. **不在未配置时 import 驱动**：`postgres` 保持懒加载，未启用的机器不会连库。
 * 2. **完整迁移，不补零散 DDL**：每套用例都从仓库 `drizzle/` 执行 Drizzle
 *    版本化迁移；迁移记录让不同套件的重复初始化保持幂等。
 * 3. **先迁移再校验**：缺表提示指向 `npm run test:integration` 的同一自动迁移链，
 *    初始化只依赖仓库内的版本化迁移文件。
 * 4. **闸门不通过不抛错、不连库**：`describeIntegration` 直接 skip。
 */

const gate = evaluateIntegrationGate(process.env);
const gateEnabled = gate.enabled === true;
const gateReason = gate.enabled === false ? gate.reason : '';
const gateUrl = gate.enabled === true ? gate.url : '';

if (gate.enabled === false && gate.refused === true) {
  // 拒绝执行要让操作者看见，而不是静默跳过
  // eslint-disable-next-line no-console
  console.error(`[integration] ${gate.reason}`);
}

export const integrationEnabled = gateEnabled;
export const integrationReason = gateReason;

/** 未启用时 `describe.skip`，启用时正常 `describe` */
export const describeIntegration = gateEnabled ? describe : describe.skip;

export function requireIntegrationUrl(): string {
  if (!gateEnabled) throw new Error(`集成用例未启用：${gateReason}`);
  return gateUrl;
}

/** 懒加载 postgres.js，未启用的集成用例不会创建连接 */
export function createSql(connectionString: string) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const postgres = require('postgres') as typeof import('postgres');
  return postgres(connectionString, {
    max: 2,
    onnotice: () => undefined,
  });
}

export type IntegrationSql = ReturnType<typeof createSql>;

export function createDb(
  sqlClient: IntegrationSql,
): PostgresJsDatabase<typeof schema> {
  return drizzle(sqlClient, { schema }) as unknown as PostgresJsDatabase<
    typeof schema
  >;
}

/**
 * 每套集成用例的初始化入口：闸门放行后执行仓库内全部版本化迁移，再校验业务表。
 * Drizzle 的迁移记录保证同一测试库上重复执行不会重放已完成的迁移。
 */
export async function setupTestDatabase(
  sqlClient: IntegrationSql,
): Promise<void> {
  if (!gateEnabled) {
    throw new Error(`集成用例未启用，不能执行数据库迁移：${gateReason}`);
  }

  await migrate(drizzle(sqlClient), {
    migrationsFolder: path.resolve(__dirname, '../../../drizzle'),
  });
  await assertTables(sqlClient);
}

const REQUIRED_TABLES = [
  'live_room',
  'live_booking',
  'makeup_room',
  'makeup_booking',
  'streamer_score',
  'attendance_log',
  'booking_audit_log',
  'notification_outbox',
] as const;

/**
 * 防御性校验自动迁移后的业务表。缺表时提示重跑同一集成初始化链，
 * 不引入另一套手工建表流程。
 */
export async function assertTables(sqlClient: IntegrationSql): Promise<void> {
  const rows = await sqlClient<{ table_name: string }[]>`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_name = any(${REQUIRED_TABLES as unknown as string[]})
  `;
  const present = new Set(rows.map((r) => r.table_name));
  const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
  if (missing.length > 0) {
    throw new Error(
      `自动迁移后测试库仍缺少业务表：${missing.join(', ')}。` +
        '请修复迁移错误后重新运行 npm run test:integration；' +
        '该命令会在安全闸门放行后自动执行仓库 drizzle/ 下的全部版本化迁移。',
    );
  }
}

/** 清空用例涉及的表；CASCADE 会一并清掉引用它们的表（专用测试分支才允许） */
export async function truncateTables(
  sqlClient: IntegrationSql,
  tables: readonly string[],
): Promise<void> {
  await sqlClient.unsafe(
    `TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`,
  );
}

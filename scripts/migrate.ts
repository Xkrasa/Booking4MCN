import 'dotenv/config';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { resolve } from 'node:path';
import { parseRuntimeConfig } from '../server/platform/runtime-config';

async function main() {
  const config = parseRuntimeConfig();
  const client = postgres(config.databaseUrl, { max: 1 });
  try {
    await migrate(drizzle(client), {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
    console.log('[migrate] 数据库迁移完成');
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('[migrate] 执行失败:', error instanceof Error ? error.message : error);
  process.exit(1);
});

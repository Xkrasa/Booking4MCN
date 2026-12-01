import { Global, Logger, Module, OnModuleDestroy, Inject } from '@nestjs/common';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseRuntimeConfig } from './runtime-config';

export const DRIZZLE_DATABASE = Symbol('DRIZZLE_DATABASE');
export const POSTGRES_CLIENT = Symbol('POSTGRES_CLIENT');
export type { PostgresJsDatabase };

@Global()
@Module({
  providers: [
    {
      provide: POSTGRES_CLIENT,
      useFactory: () => {
        const config = parseRuntimeConfig();
        return postgres(config.databaseUrl, {
          max: Number(process.env.DB_POOL_MAX || '20'),
          idle_timeout: 20,
          connect_timeout: 10,
        });
      },
    },
    {
      provide: DRIZZLE_DATABASE,
      inject: [POSTGRES_CLIENT],
      useFactory: (client: ReturnType<typeof postgres>) => drizzle(client),
    },
  ],
  exports: [DRIZZLE_DATABASE, POSTGRES_CLIENT],
})
export class DatabaseModule implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseModule.name);

  constructor(
    @Inject(POSTGRES_CLIENT)
    private readonly client: ReturnType<typeof postgres>,
  ) {}

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.end({ timeout: 5 });
    } catch (err) {
      this.logger.warn(
        `关闭数据库连接池失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

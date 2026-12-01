import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { systemSetting } from '@server/database/schema';
import {
  DEFAULT_SYSTEM_SETTINGS,
  mergeSystemSettings,
  type SystemSettings,
} from '@shared/system-settings';

export const GLOBAL_SETTINGS_KEY = 'global';

@Injectable()
export class SystemSettingsService implements OnModuleInit {
  private readonly logger = new Logger(SystemSettingsService.name);
  private cachedSettings: SystemSettings = { ...DEFAULT_SYSTEM_SETTINGS };

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.reloadFromDb();
  }

  /** 启动期读不到设置时沿用安全默认值；受保护写操作使用 getCurrentSettings，读库失败直接拒绝。 */
  async reloadFromDb(): Promise<SystemSettings> {
    try {
      return await this.readCurrentSettings();
    } catch (err) {
      this.logger.warn(`启动期加载系统设置失败: ${err instanceof Error ? err.message : String(err)}`);
      return this.cachedSettings;
    }
  }

  private async readCurrentSettings(): Promise<SystemSettings> {
    const rows = await this.db
      .select()
      .from(systemSetting)
      .where(eq(systemSetting.key, GLOBAL_SETTINGS_KEY))
      .limit(1);
    const loaded = rows.length > 0 && rows[0]?.value && typeof rows[0].value === 'object'
      ? mergeSystemSettings(rows[0].value as Partial<SystemSettings>)
      : { ...DEFAULT_SYSTEM_SETTINGS };
    this.cachedSettings = loaded;
    return { ...loaded };
  }

  getSettings(): SystemSettings {
    return { ...this.cachedSettings };
  }

  /** 写路径必须读取最新配置，避免多实例或另一管理端更新后长期使用旧缓存。 */
  async getCurrentSettings(): Promise<SystemSettings> {
    return this.readCurrentSettings();
  }

  async updateSettings(
    patch: Partial<SystemSettings>,
    operatorUserId?: string,
  ): Promise<SystemSettings> {
    const current = await this.readCurrentSettings();
    const next = mergeSystemSettings({ ...current, ...patch });
    const now = new Date();

    await this.db
      .insert(systemSetting)
      .values({
        key: GLOBAL_SETTINGS_KEY,
        value: next,
        updatedAt: now,
        updatedBy: operatorUserId ?? null,
      })
      .onConflictDoUpdate({
        target: systemSetting.key,
        set: {
          value: next,
          updatedAt: now,
          updatedBy: operatorUserId ?? null,
        },
      });

    this.cachedSettings = next;
    return { ...next };
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { inAppNotification } from '@server/database/schema';
import { and, count, desc, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import type {
  InAppNotificationItem,
  InAppNotificationKind,
  InAppNotificationListResponse,
} from '@shared/in-app-notification';

const DEFAULT_NOTIFICATION_LIMIT = 30;
const MAX_NOTIFICATION_LIMIT = 100;
const RETENTION_DAYS = 90;

export interface CreateInAppNotificationInput {
  userId?: string | null;
  kind: InAppNotificationKind;
  title: string;
  body?: string;
  link?: string | null;
  relatedBookingId?: string | null;
}

@Injectable()
export class InAppNotificationService {
  private readonly logger = new Logger(InAppNotificationService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  /**
   * 写入一条站内通知（非阻塞副作用）：
   * - 无 userId（如历史占位数据）时直接跳过；
   * - 落库失败只记 warn 日志，绝不影响主预约/审批事务的结果。
   */
  async createSafe(input: CreateInAppNotificationInput): Promise<void> {
    const userId = (input.userId ?? '').trim();
    if (!userId) return;
    const title = (input.title ?? '').trim().slice(0, 200);
    if (!title) return;

    try {
      await this.db.insert(inAppNotification).values({
        userId,
        kind: input.kind,
        title,
        body: (input.body ?? '').trim(),
        link: input.link?.trim() || null,
        relatedBookingId: input.relatedBookingId?.trim() || null,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `站内通知写入失败（不影响主流程）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 查询当前用户的最近通知列表及未读总数 */
  async listForUser(
    userId: string,
    limit = DEFAULT_NOTIFICATION_LIMIT,
  ): Promise<InAppNotificationListResponse> {
    const uid = (userId ?? '').trim();
    if (!uid) return { items: [], unreadCount: 0 };

    const safeLimit = Math.min(
      Math.max(Number(limit) || DEFAULT_NOTIFICATION_LIMIT, 1),
      MAX_NOTIFICATION_LIMIT,
    );

    const [rows, unreadRows] = await Promise.all([
      this.db
        .select({
          id: inAppNotification.id,
          userId: inAppNotification.userId,
          kind: inAppNotification.kind,
          title: inAppNotification.title,
          body: inAppNotification.body,
          link: inAppNotification.link,
          relatedBookingId: inAppNotification.relatedBookingId,
          readAt: inAppNotification.readAt,
          createdAt: inAppNotification.createdAt,
        })
        .from(inAppNotification)
        .where(eq(inAppNotification.userId, uid))
        .orderBy(desc(inAppNotification.createdAt))
        .limit(safeLimit),
      this.db
        .select({ total: count() })
        .from(inAppNotification)
        .where(
          and(eq(inAppNotification.userId, uid), isNull(inAppNotification.readAt)),
        ),
    ]);

    const items: InAppNotificationItem[] = rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      kind: row.kind,
      title: row.title,
      body: row.body,
      link: row.link ?? null,
      relatedBookingId: row.relatedBookingId ?? null,
      readAt: row.readAt instanceof Date ? row.readAt.toISOString() : (row.readAt ?? null),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : String(row.createdAt ?? new Date().toISOString()),
    }));

    const unreadCount = Number(unreadRows[0]?.total ?? 0);
    return { items, unreadCount };
  }

  /** 将当前用户指定的站内通知标记为已读（幂等，严格限定本人） */
  async markRead(userId: string, id: string): Promise<{ success: boolean }> {
    const uid = (userId ?? '').trim();
    if (!uid || !id) return { success: false };

    await this.db
      .update(inAppNotification)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(inAppNotification.id, id),
          eq(inAppNotification.userId, uid),
          isNull(inAppNotification.readAt),
        ),
      );
    return { success: true };
  }

  /** 将当前用户所有未读站内通知一键已读 */
  async markAllRead(userId: string): Promise<{ updatedCount: number }> {
    const uid = (userId ?? '').trim();
    if (!uid) return { updatedCount: 0 };

    const updated = await this.db
      .update(inAppNotification)
      .set({ readAt: new Date() })
      .where(
        and(eq(inAppNotification.userId, uid), isNull(inAppNotification.readAt)),
      )
      .returning({ id: inAppNotification.id });

    return { updatedCount: updated.length };
  }

  /** 每天凌晨清理超过 90 天的已读通知，控制表体积 */
  @Cron(CronExpression.EVERY_DAY_AT_4AM, { timeZone: 'Asia/Shanghai' })
  async pruneOldReadNotifications(): Promise<number> {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400 * 1000);
    try {
      const deleted = await this.db
        .delete(inAppNotification)
        .where(
          and(
            isNotNull(inAppNotification.readAt),
            lt(inAppNotification.createdAt, cutoff),
          ),
        )
        .returning({ id: inAppNotification.id });
      if (deleted.length > 0) {
        this.logger.log(`已清理 ${deleted.length} 条超过 ${RETENTION_DAYS} 天的已读站内通知`);
      }
      return deleted.length;
    } catch (err: unknown) {
      this.logger.warn(
        `站内通知清理失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }
  }
}

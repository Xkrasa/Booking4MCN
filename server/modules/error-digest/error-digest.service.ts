import { Inject, Injectable, Logger } from '@nestjs/common';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { sql } from 'drizzle-orm';
import { OutboxService } from '@server/modules/notification/outbox.service';
import type { OutboxTopic } from '@server/modules/notification/outbox.types';
import { redactText } from '@server/common/redaction';
import { ERROR_DIGEST_RECEIVER_OPEN_IDS } from '@server/common/admin-ids';

interface OutboxDeadLetterRow {
  id: string;
  topic: string;
  error_message: string | null;
}

export interface UnreportedErrorRow {
  id: string;
  source: string;
  message: string;
  path: string | null;
  method: string | null;
  occurrence_count: number;
  last_seen_at: Date;
}

/** 日报幂等键（上海时区「天-小时」，同小时重复触发命中 ON CONFLICT 被跳过） */
export function buildErrorDigestKey(now: Date | number): string {
  const nowShanghai = toShanghaiString(now);
  return `${nowShanghai.slice(0, 10)}-${nowShanghai.slice(11, 13)}`;
}

/** 拼装日报文本行（totalOccurrences 为全量累计次数，与展示 LIMIT 解耦） */
export function buildErrorDigestLines(input: {
  rows: UnreportedErrorRow[];
  total: number;
  totalOccurrences: number;
}): string[] {
  const { rows, total, totalOccurrences } = input;
  const lines: string[] = [
    '【预约系统错误报告】',
    `未处理错误 ${total} 类（展示最近 ${Math.min(rows.length, 20)} 类，累计发生约 ${totalOccurrences} 次）：`,
  ];
  rows.forEach((row: UnreportedErrorRow, index: number) => {
    const time = toShanghaiString(row.last_seen_at);
    if (row.source === 'outbox_dead_letter') {
      lines.push(`${index + 1}. [通知死信] ${redactText(row.message)}（最近 ${time}）`);
    } else {
      lines.push(
        `${index + 1}. [接口异常] ${row.method ?? ''} ${row.path ?? ''} — ${redactText(truncate(row.message, 80))}（x${row.occurrence_count}，最近 ${time}）`,
      );
    }
  });
  if (total > rows.length) {
    lines.push(`…另有 ${total - rows.length} 类未展示`);
  }
  lines.push('请结合应用日志与错误指纹排查并修复对应异常。');
  return lines;
}

function truncate(text: string, max: number): string {
  const singleLine = text.split('\n')[0] ?? '';
  return singleLine.length > max ? `${singleLine.slice(0, max)}…` : singleLine;
}

/** 上海时区 'YYYY-MM-DD HH:mm'（Intl 零依赖，避免 dayjs 导入形态差异） */
function toShanghaiString(value: Date | number): string {
  const d = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(d)
    .replace(',', '');
}

@Injectable()
export class ErrorDigestService {
  private readonly logger = new Logger(ErrorDigestService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly outboxService: OutboxService,
  ) {}

  /** 全局异常过滤器调用：记录一次未处理异常（按指纹聚合计数，失败仅告警不影响响应） */
  async recordHttpError(input: {
    method: string;
    path: string;
    message: string;
    stack: string;
  }): Promise<void> {
    const method = truncate(input.method, 8);
    const path = truncate(input.path, 100);
    const fingerprint = `http:${method}:${path}:${redactText(truncate(input.message, 60))}`.slice(0, 200);
    try {
      await this.db.execute(sql`
        INSERT INTO runtime_error_log (fingerprint, source, message, path, method)
        VALUES (${fingerprint}, 'http_exception',
                ${redactText(truncate(input.message, 500))},
                ${path}, ${method})
        ON CONFLICT (fingerprint) DO UPDATE SET
          occurrence_count = runtime_error_log.occurrence_count + 1,
          last_seen_at = now(),
          message = EXCLUDED.message
      `);
    } catch (err) {
      this.logger.warn(
        `异常落库失败（不影响响应）：${redactText(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  /** 每日错误日报：同步通知死信 → 聚合未推送错误 → 入队飞书推送 → 标记已推送 */
  async runDailyDigest(): Promise<void> {
    const deadLetters = await this.syncDeadLetters();
    const rows = (await this.db.execute(sql`
      SELECT id, source, message, path, method, occurrence_count, last_seen_at
      FROM runtime_error_log
      WHERE reported_at IS NULL
      ORDER BY last_seen_at DESC
      LIMIT 20
    `)) as unknown as UnreportedErrorRow[];

    // 空表短路看 rows 而非 total：rows/total 两次查询非原子，毫秒间新落库的错误不应发出「展示最近 0 类」空壳日报，留到下一时段重报
    if (rows.length === 0) {
      this.logger.log('每日错误日报：无未处理错误，跳过推送');
      return;
    }

    const aggRows = (await this.db.execute(sql`
      SELECT count(*)::int AS total, COALESCE(sum(occurrence_count), 0)::int AS total_occ
      FROM runtime_error_log WHERE reported_at IS NULL
    `)) as unknown as Array<{ total: number; total_occ: number }>;
    const total = aggRows[0]?.total ?? 0;
    const totalOccurrences = aggRows[0]?.total_occ ?? 0;
    const lines = buildErrorDigestLines({ rows, total, totalOccurrences });

    const digestKey = buildErrorDigestKey(Date.now());
    const result = await this.outboxService.enqueue(
      'feishu.openapi_text' as OutboxTopic,
      {
        receiver_open_ids: ERROR_DIGEST_RECEIVER_OPEN_IDS,
        text: lines.join('\n'),
      },
      { idempotencyKey: `error_digest:${digestKey}` },
    );

    // 入队失败或同小时幂等命中时都不标记 reported_at，错误保留到下一时段重报，避免"被标记但从未推送"
    if (!result.inserted) {
      if (result.error) {
        this.logger.error(
          `每日错误日报入队失败，本次不标记（下一时段自动重报）：${
            redactText(result.error instanceof Error ? result.error.message : String(result.error))
          }`,
        );
      } else {
        this.logger.warn(
          `每日错误日报：同小时已推送（幂等键 error_digest:${digestKey} 命中），跳过标记，未处理错误保留至下一时段`,
        );
      }
      return;
    }

    // 只标记本轮 SELECT 出的行：入队 IO 期间新落库的错误不应被误标为已上报（TOCTOU）
    const ids = rows.map((row: UnreportedErrorRow) => row.id);
    await this.db.execute(sql`
      UPDATE runtime_error_log SET reported_at = now(), _updated_at = now()
      WHERE reported_at IS NULL
        AND id = ANY(ARRAY[${sql.join(
          ids.map((id: string) => sql`${id}`),
          sql`, `,
        )}]::uuid[])
    `);
    this.logger.log(
      `每日错误日报已入队：新增 ${total} 类错误（含死信同步新增 ${deadLetters} 条），已标记推送`,
    );
  }

  /** 把 outbox 死信同步进 runtime_error_log（每条死信一行，幂等不重复计数）；返回实际新增行数 */
  private async syncDeadLetters(): Promise<number> {
    const rows = (await this.db.execute(sql`
      SELECT o.id, o.topic, o.error_message FROM notification_outbox o
      WHERE o.status = 'dead_letter'
        AND NOT EXISTS (
          SELECT 1 FROM runtime_error_log r
          WHERE r.fingerprint = 'outbox_dl:' || o.id::text
        )
      ORDER BY o.created_at ASC
      LIMIT 50
    `)) as unknown as OutboxDeadLetterRow[];
    let inserted = 0;
    for (const row of rows) {
      const message = `通知投递失败 [${row.topic}]：${redactText(truncate(row.error_message ?? '未知原因', 200))}`;
      try {
        const insertedRows = (await this.db.execute(sql`
          INSERT INTO runtime_error_log (fingerprint, source, message)
          VALUES (${'outbox_dl:' + row.id.slice(0, 188)}, 'outbox_dead_letter', ${message.slice(0, 500)})
          ON CONFLICT (fingerprint) DO NOTHING
          RETURNING fingerprint
        `)) as unknown as Array<{ fingerprint: string }>;
        inserted += insertedRows.length;
      } catch (error) {
        this.logger.warn(
          `死信落库失败（${row.id}），已跳过：${redactText(error instanceof Error ? error.message : String(error))}`,
        );
      }
    }
    return inserted;
  }
}

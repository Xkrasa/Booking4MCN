import { OutboxService } from '@server/modules/notification/outbox.service';

/**
 * Outbox 认领-投递-结算的控制流（票 06）。
 *
 * 能证明什么：**先认领再投递**、每行独立结算、结算返回 0 行（租约已被接管）时
 * 不抛错也不重试、一行失败不影响同批其他行。
 *
 * 不能证明什么：`FOR UPDATE SKIP LOCKED` 的真实互斥与租约回收（需要两个真实会话）。
 * 那部分留给集成用例——替身连接池在这里只会给出"看起来对"的假证据。
 */

function makeRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    topic: 'feishu.appointment_status',
    payload: '{}',
    status: 'pending',
    attempts: 0,
    max_attempts: 5,
    next_attempt_at: new Date(),
    idempotency_key: `k-${id}`,
    related_booking_id: null,
    created_at: new Date(),
    sent_at: null,
    error_message: null,
    ...overrides,
  };
}

/**
 * 把 drizzle 的 SQL 对象粗略还原成文本，用来判断有没有 `RETURNING`。
 *
 * 为什么要这层：postgres.js 对**不带 RETURNING** 的 UPDATE 返回空数组（受影响行数
 * 在 `Result.count` 上，不在 rows 里）。结算若靠 `rows.length` 判成功，就会永远判成
 * "租约已被接管"，行卡在 processing，租约到期后被反复重投。
 */
function sqlText(query: unknown): string {
  const chunks = (query as { queryChunks?: Array<{ value?: unknown }> })?.queryChunks ?? [];
  return chunks
    .map((chunk) => {
      const value = chunk?.value;
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
      return '';
    })
    .join(' ');
}

function makeService(options: {
  rows: ReturnType<typeof makeRow>[];
  /** 结算返回的行数：0 表示租约已被别的 worker 接管 */
  settleRows?: (index: number) => unknown[];
}) {
  const statements: unknown[] = [];
  const updateWithoutReturning: string[] = [];
  let executeIndex = 0;

  const db = {
    execute: jest.fn(async (query: unknown) => {
      statements.push(query);
      const text = sqlText(query);
      const isUpdate = /^\s*UPDATE/i.test(text.replace(/\s+/g, ' ').trim());
      const hasReturning = /RETURNING/i.test(text);
      if (isUpdate && !hasReturning) updateWithoutReturning.push(text);
      const index = executeIndex;
      executeIndex += 1;
      if (index === 0) return options.rows;
      // 模拟 postgres.js：不带 RETURNING 的 UPDATE 拿不到行
      if (isUpdate && !hasReturning) return [];
      const settle = options.settleRows ?? (() => [{ id: 'settled' }]);
      return settle(index - 1);
    }),
  } as never;

  return { service: new OutboxService(db), statements, updateWithoutReturning };
}

describe('OutboxService.processDue — 认领与结算', () => {
  it('先认领、再逐行投递与结算；同批两行互不影响', async () => {
    const { service, statements, updateWithoutReturning } = makeService({
      rows: [makeRow('m-1'), makeRow('m-2')],
    });
    const dispatched: string[] = [];

    const processed = await service.processDue(async (message) => {
      dispatched.push(message.id);
    });

    expect(processed).toBe(2);
    expect(dispatched).toEqual(['m-1', 'm-2']);
    // 1 次认领 + 2 次结算
    expect(statements).toHaveLength(3);
    // 结算必须带 RETURNING：否则 postgres.js 返回空数组，CAS 永远判失败，
    // 行卡在 processing → 租约到期反复重投（真实事故形态，不是理论风险）
    expect(updateWithoutReturning).toEqual([]);
  });

  it('结算未命中（租约被接管）不抛错，也不影响后续行', async () => {
    const { service } = makeService({
      rows: [makeRow('m-1'), makeRow('m-2')],
      settleRows: (index) => (index === 0 ? [] : [{ id: 'settled' }]),
    });
    const dispatched: string[] = [];

    await expect(
      service.processDue(async (message) => {
        dispatched.push(message.id);
      }),
    ).resolves.toBe(2);
    expect(dispatched).toEqual(['m-1', 'm-2']);
  });

  it('单行投递失败 → 走失败结算，同批其他行继续投递', async () => {
    const { service, statements } = makeService({ rows: [makeRow('bad'), makeRow('good')] });
    const dispatched: string[] = [];

    const processed = await service.processDue(async (message) => {
      if (message.id === 'bad') throw new Error('飞书限流');
      dispatched.push(message.id);
    });

    expect(processed).toBe(2);
    expect(dispatched).toEqual(['good']);
    // 认领 + 两行结算（失败行也结算，只是状态是 failed）
    expect(statements).toHaveLength(3);
  });

  it('认领语句失败（表未初始化）→ 返回 0，不抛错', async () => {
    const db = {
      execute: jest.fn().mockRejectedValue(new Error('relation does not exist')),
    } as never;
    const service = new OutboxService(db);

    await expect(service.processDue(async () => undefined)).resolves.toBe(0);
  });

  it('没有到期消息 → 不调用投递器', async () => {
    const { service } = makeService({ rows: [] });
    const dispatcher = jest.fn();

    await expect(service.processDue(dispatcher)).resolves.toBe(0);
    expect(dispatcher).not.toHaveBeenCalled();
  });
});

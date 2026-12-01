import { OutboxService } from '@server/modules/notification/outbox.service';
import {
  createDb,
  createSql,
  describeIntegration,
  requireIntegrationUrl,
  setupTestDatabase,
  truncateTables,
  type IntegrationSql,
} from './support/test-db';

/**
 * Outbox 认领与租约——**两个真实连接**（票 06 的验收，票 13 的接缝）。
 *
 * `FOR UPDATE SKIP LOCKED` 的效果只能由两个并发会话证明：替身连接池里
 * "看起来只被认领一次"是因为根本没有竞争。这里刻意让两个实例同时 claim，
 * 再用"每个 id 只被投递一次"反推互斥成立。
 */

const TABLES = ['notification_outbox'] as const;

describeIntegration('Outbox：原子认领、CAS 结算与租约回收（真实库）', () => {
  let sqlA: IntegrationSql;
  let sqlB: IntegrationSql;
  let workerA: OutboxService;
  let workerB: OutboxService;

  beforeAll(async () => {
    const url = requireIntegrationUrl();
    sqlA = createSql(url);
    sqlB = createSql(url);
    await setupTestDatabase(sqlA);
    workerA = new OutboxService(createDb(sqlA) as never);
    workerB = new OutboxService(createDb(sqlB) as never);
  });

  afterAll(async () => {
    if (sqlA) await sqlA.end({ timeout: 5 });
    if (sqlB) await sqlB.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await truncateTables(sqlA, TABLES);
  });

  async function seedPending(count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await sqlA`
        insert into notification_outbox
          (id, topic, payload, status, attempts, max_attempts, next_attempt_at, idempotency_key)
        values
          (gen_random_uuid()::text, 'feishu.appointment_status', '{}'::jsonb,
           'pending', 0, 5, now() - interval '1 minute', ${`it-${i}`})
      `;
    }
  }

  it('两个实例并发认领同一批：每条只被投递一次', async () => {
    await seedPending(6);
    const delivered: string[] = [];

    const dispatcher = async (message: { id: string }) => {
      delivered.push(message.id);
      // 留出交错窗口，放大会话竞争
      await new Promise((resolve) => setTimeout(resolve, 40));
    };

    await Promise.all([
      workerA.processDue(dispatcher, 10),
      workerB.processDue(dispatcher, 10),
    ]);

    expect(delivered).toHaveLength(6);
    expect(new Set(delivered).size).toBe(6);
  });

  it('结算必须由认领者完成：租约被接管后旧 worker 写不回状态', async () => {
    // 造一条"被死掉的 worker 认领、租约已过期"的行
    const [row] = await sqlA<{ id: string }[]>`
      insert into notification_outbox
        (id, topic, payload, status, attempts, max_attempts, next_attempt_at,
         idempotency_key, locked_by, lease_until)
      values
        (gen_random_uuid()::text, 'feishu.appointment_status', '{}'::jsonb,
         'processing', 0, 5, now() - interval '1 minute',
         'it-lease', 'dead-worker', now() - interval '1 minute')
      returning id
    `;

    const delivered: string[] = [];
    await workerA.processDue(async (message) => {
      delivered.push(message.id);
    }, 10);

    expect(delivered).toEqual([row.id]);

    const [after] = await sqlA<{ status: string; locked_by: string | null }[]>`
      select status, locked_by from notification_outbox where id = ${row.id}
    `;
    expect(after.status).toBe('sent');
    // 结算后租约释放，避免行被"永远处理中"
    expect(after.locked_by).toBeNull();
  });

  it('失败结算按行独立：一行失败不影响同批其他行投递', async () => {
    await seedPending(3);
    const delivered: string[] = [];
    let first = true;

    await workerA.processDue(async (message) => {
      if (first) {
        first = false;
        throw new Error('模拟下游失败');
      }
      delivered.push(message.id);
    }, 10);

    expect(delivered.length).toBe(2);
    const [failed] = await sqlA<{ count: number }[]>`
      select count(*)::int as count from notification_outbox where status = 'failed'
    `;
    expect(failed.count).toBe(1);
  });
});

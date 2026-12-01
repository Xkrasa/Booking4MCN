import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import {
  buildErrorDigestKey,
  buildErrorDigestLines,
  ErrorDigestService,
} from '@server/modules/error-digest/error-digest.service';
import type { UnreportedErrorRow } from '@server/modules/error-digest/error-digest.service';
import { ERROR_DIGEST_RECEIVER_OPEN_IDS } from '@server/common/admin-ids';

import { fake } from '../helpers/test-doubles';
function makeRow(overrides: Partial<UnreportedErrorRow> = {}): UnreportedErrorRow {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    source: 'http_exception',
    message: 'boom',
    path: '/api/test',
    method: 'GET',
    occurrence_count: 1,
    last_seen_at: new Date('2026-09-08T09:30:00+08:00'),
    ...overrides,
  };
}

describe('每日错误日报纯函数 (Error Digest Spec)', () => {
  describe('buildErrorDigestKey（上海时区「天-小时」幂等键）', () => {
    it('上海时区 9:30 → 当天 09 键', () => {
      expect(buildErrorDigestKey(new Date('2026-09-08T09:30:00+08:00'))).toBe(
        '2026-09-08-09',
      );
    });

    it('UTC 时间按上海时区换算（01:05Z = 上海 09:05）', () => {
      expect(buildErrorDigestKey(new Date('2026-09-08T01:05:00Z'))).toBe(
        '2026-09-08-09',
      );
    });

    it('跨日边界：上海 0 点归属新的一天', () => {
      expect(buildErrorDigestKey(new Date('2026-09-08T16:05:00Z'))).toBe(
        '2026-09-09-00',
      );
    });

    it('13 点时段独立于 9 点时段（双时段推送幂等隔离）', () => {
      expect(buildErrorDigestKey(new Date('2026-09-08T13:00:00+08:00'))).toBe(
        '2026-09-08-13',
      );
    });
  });

  describe('buildErrorDigestLines（日报文案拼装）', () => {
    it('接口异常行含 method/path/单类次数/最近时间', () => {
      const lines = buildErrorDigestLines({
        rows: [makeRow({ occurrence_count: 3 })],
        total: 1,
        totalOccurrences: 3,
      });
      expect(lines[0]).toBe('【预约系统错误报告】');
      expect(lines[1]).toContain('未处理错误 1 类');
      expect(lines[1]).toContain('累计发生约 3 次');
      expect(lines[2]).toContain('[接口异常] GET /api/test');
      expect(lines[2]).toContain('x3');
      expect(lines[2]).toContain('09:30');
    });

    it('死信行使用通知死信格式（无 method/path）', () => {
      const lines = buildErrorDigestLines({
        rows: [
          makeRow({
            id: '00000000-0000-0000-0000-000000000002',
            source: 'outbox_dead_letter',
            message: '通知投递失败 [feishu.openapi_text]：timeout',
          }),
        ],
        total: 1,
        totalOccurrences: 1,
      });
      expect(lines[2]).toContain('[通知死信] 通知投递失败');
      expect(lines[2]).not.toContain('[接口异常]');
    });

    it('全量累计次数与展示行解耦：totalOccurrences > 展示行合计时如实呈现', () => {
      const rows = [makeRow({ occurrence_count: 5 })];
      const lines = buildErrorDigestLines({
        rows,
        total: 2,
        totalOccurrences: 500,
      });
      expect(lines[1]).toContain('累计发生约 500 次');
      expect(lines).toContain('…另有 1 类未展示');
      expect(lines[lines.length - 1]).toContain('错误指纹');
    });

    it('超长 message 截断到 80 字符（单行且带省略号）', () => {
      const long = 'x'.repeat(200);
      const lines = buildErrorDigestLines({
        rows: [makeRow({ message: long })],
        total: 1,
        totalOccurrences: 1,
      });
      expect(lines[2]).toContain('…');
      expect(lines[2].length).toBeLessThan(200);
    });
  });
});

describe('runDailyDigest 编排（mock db）(Error Digest Spec)', () => {
  const dialect = new PgDialect();
  let mockDb: { execute: jest.Mock };
  let mockEnqueue: jest.Mock;
  let service: ErrorDigestService;

  beforeEach(() => {
    mockDb = { execute: jest.fn() };
    mockEnqueue = jest.fn().mockResolvedValue({ inserted: true });
    service = new ErrorDigestService(fake(mockDb), fake({
      enqueue: mockEnqueue,
    }));
    // 第一次 execute 固定为 syncDeadLetters 的死信查询，返回无死信
    mockDb.execute.mockResolvedValueOnce([]);
  });

  function renderedSql(callIndex: number): string {
    const arg = mockDb.execute.mock.calls[callIndex][0] as SQL;
    return dialect.sqlToQuery(arg).sql;
  }

  function renderedParams(callIndex: number): unknown[] {
    const arg = mockDb.execute.mock.calls[callIndex][0] as SQL;
    return dialect.sqlToQuery(arg).params as unknown[];
  }

  it('空表短路：rows 为空时不再发起聚合查询、不入队、不标记', async () => {
    mockDb.execute.mockResolvedValueOnce([]);
    await service.runDailyDigest();
    expect(mockDb.execute).toHaveBeenCalledTimes(2);
    expect(renderedSql(1)).toContain('LIMIT 20');
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('正常推送：聚合一次取 total/total_occ，enqueue 接收人与幂等键正确，UPDATE 只标记 rows ids', async () => {
    const row = makeRow({ occurrence_count: 3 });
    mockDb.execute
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ total: 2, total_occ: 7 }])
      .mockResolvedValueOnce([]);
    await service.runDailyDigest();

    expect(mockDb.execute).toHaveBeenCalledTimes(4);
    expect(renderedSql(2)).toContain('count(*)');
    expect(renderedSql(2)).toContain('sum(occurrence_count)');
    expect(renderedSql(3)).toContain('UPDATE runtime_error_log');
    expect(renderedParams(3)).toContain(row.id);

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const [topic, payload, opts] = mockEnqueue.mock.calls[0] as [
      string,
      { receiver_open_ids: string[]; text: string },
      { idempotencyKey: string },
    ];
    expect(topic).toBe('feishu.openapi_text');
    expect(payload.receiver_open_ids).toEqual(ERROR_DIGEST_RECEIVER_OPEN_IDS);
    expect(payload.text).toContain('未处理错误 2 类');
    expect(payload.text).toContain('累计发生约 7 次');
    expect(opts.idempotencyKey).toMatch(/^error_digest:\d{4}-\d{2}-\d{2}-\d{2}$/);
  });

  it('enqueue 未插入（同小时幂等冲突）：不执行 UPDATE 标记，错误保留下一时段重报', async () => {
    mockDb.execute
      .mockResolvedValueOnce([makeRow()])
      .mockResolvedValueOnce([{ total: 1, total_occ: 1 }]);
    mockEnqueue.mockResolvedValue({ inserted: false, error: undefined });
    await service.runDailyDigest();
    expect(mockDb.execute).toHaveBeenCalledTimes(3);
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
  });
});

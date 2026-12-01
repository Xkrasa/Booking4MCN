import type { PostgresJsDatabase } from '@server/platform';
import { fake } from '../helpers/test-doubles';
import { DebugFeedbackRemindAutomationService } from '@server/modules/debug-feedback-remind/debug-feedback-remind.automation';
import { OutboxService } from '@server/modules/notification/outbox.service';

/**
 * 调试反馈提醒的触发器入口兜底（对齐妆造提醒验收票 10 的模式）：
 * - db 查询等任何一步失败时 handler 不得 reject（平台触发器直接报错、该档提醒
 *   静默丢失），失败必须落 runtime_error_log（与 outbox 死信同表，由每日日报带出）；
 * - 出箱 enqueueText 非事务路径永不抛错（失败以 {inserted:false, error} 返回），
 *   入队失败不得计入「已入队」条数。
 */

/** drizzle 查询构建链替身：from/where/... 全部穿透，await 时落到 rows */
const chainable = (rows: unknown[]) => {
  const chain: Record<string, unknown> = {};
  const passthrough = () => chain;
  Object.assign(chain, {
    from: passthrough,
    where: passthrough,
    orderBy: passthrough,
    limit: passthrough,
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  });
  return chain;
};

/** 运营名须在 OPERATOR_OPEN_ID_MAP 内，否则走不到入队一步 */
const bookingRows = [
  { id: 'dbk-1', streamerNickname: '小鱼', operatorName: '赵一' },
  { id: 'dbk-2', streamerNickname: '小虾', operatorName: '钱二' },
];

function makeService(
  db: Record<string, jest.Mock>,
  enqueueText: jest.Mock = jest.fn().mockResolvedValue({ inserted: true }),
) {
  const service = new DebugFeedbackRemindAutomationService(
    fake<PostgresJsDatabase>(db),
    fake<OutboxService>({ enqueueText }),
  );
  return { service, enqueueText };
}

describe('debug-feedback-remind 触发器入口兜底', () => {
  it('db 查询失败 → 不 reject、返回 0，且失败落 runtime_error_log（fingerprint 含模块名）', async () => {
    const db = {
      select: jest.fn(() => {
        throw new Error('db down');
      }),
      execute: jest.fn().mockResolvedValue([]),
    };
    const { service } = makeService(db);

    await expect(service.remindForSlot(3)).resolves.toBe(0);

    expect(db.execute).toHaveBeenCalledTimes(1);
    // drizzle 的 sql 模板是对象，序列化后断言其文本 chunk
    const sqlText = JSON.stringify(db.execute.mock.calls[0][0]);
    expect(sqlText).toContain('runtime_error_log');
    expect(sqlText).toContain('debug_feedback_remind');
  });

  it('打点自身失败也只记日志，绝不外抛（二段兜底）', async () => {
    const db = {
      select: jest.fn(() => {
        throw new Error('db down');
      }),
      execute: jest.fn(() => {
        throw new Error('log write failed too');
      }),
    };
    const { service } = makeService(db);

    await expect(service.remindForSlot(5)).resolves.toBe(0);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it('入队失败（inserted:false + error，非抛错路径）不计入已入队条数', async () => {
    const db = {
      select: jest.fn(() => chainable(bookingRows)),
      execute: jest.fn().mockResolvedValue([]),
    };
    const enqueueText = jest
      .fn()
      .mockResolvedValueOnce({ inserted: true })
      .mockResolvedValueOnce({ inserted: false, error: new Error('outbox down') });
    const { service } = makeService(db, enqueueText);

    await expect(service.remindForSlot(1)).resolves.toBe(1);
    expect(enqueueText).toHaveBeenCalledTimes(2);
  });

  it('正常路径（全部入队成功）不触发兜底打点', async () => {
    const db = {
      select: jest.fn(() => chainable(bookingRows)),
      execute: jest.fn().mockResolvedValue([]),
    };
    const { service } = makeService(db);

    await expect(service.remindForSlot(1)).resolves.toBe(2);
    expect(db.execute).not.toHaveBeenCalled();
  });
});

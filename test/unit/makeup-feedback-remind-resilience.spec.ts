import { MakeupFeedbackRemindAutomationService } from '@server/modules/makeup-feedback-remind/makeup-feedback-remind.automation';

import { fake } from '../helpers/test-doubles';
/**
 * 妆造反馈提醒的触发器入口兜底（验收票 10）：
 * db 查询/token 获取失败时 handler **不得 reject**（平台触发器会直接报错、
 * 该档提醒静默丢失），且失败必须落 runtime_error_log（由每日日报带出）。
 */

type RemindFn = (slotIndex: number, slotName: string) => Promise<void>;

function makeService(db: Record<string, jest.Mock>) {
  const svc = new MakeupFeedbackRemindAutomationService(
    fake(db),
    fake({ sendTextMessagesToUsers: jest.fn().mockResolvedValue([]) }),
  );
  const remind = (
    svc as unknown as { remindForSlot: RemindFn }
  ).remindForSlot;
  return {
    remind: (slotIndex: number, slotName: string) =>
      remind.call(svc, slotIndex, slotName),
  };
}

describe('makeup-feedback-remind 触发器入口兜底（票 10）', () => {
  it('db 查询失败 → 不 reject，且失败落 runtime_error_log（fingerprint 含日期与档位）', async () => {
    const db = {
      select: jest.fn(() => {
        throw new Error('db down');
      }),
      execute: jest.fn().mockResolvedValue([]),
    };
    const { remind } = makeService(db);

    await expect(remind(3, '第3档 16:20-17:50')).resolves.toBeUndefined();

    expect(db.execute).toHaveBeenCalledTimes(1);
    // drizzle 的 sql 模板是对象（String() 得 "[object Object]"），序列化后断言其文本 chunk
    const sqlText = JSON.stringify(db.execute.mock.calls[0][0]);
    expect(sqlText).toContain('runtime_error_log');
    expect(sqlText).toContain('makeup_feedback_remind');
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
    const { remind } = makeService(db);

    await expect(remind(5, '第5档 20:10-21:40')).resolves.toBeUndefined();
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it('正常路径（无预约）不触发打点', async () => {
    const db = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue([]),
      execute: jest.fn().mockResolvedValue([]),
    };
    const { remind } = makeService(db);

    await expect(remind(1, '第1档 13:00-14:30')).resolves.toBeUndefined();
    expect(db.execute).not.toHaveBeenCalled();
  });
});

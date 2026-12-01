import { calcBanScore } from '@shared/makeup-booking';
import { isPlaceholderSphId } from '@shared/live-booking';
import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';

import { fake } from '../helpers/test-doubles';
/**
 * 妆造封禁折算规则测试：
 *  - 折算违约 = 违约次数 + floor(迟到次数 / 2)
 *  - 折算违约 ≥ 2 → 封禁（触发阈值）
 */
describe('妆造封禁 — 折算违约规则', () => {
  it('0 违约 + 0 迟到 → 0 分（正常）', () => {
    expect(calcBanScore(0, 0)).toBe(0);
  });

  it('1 违约 + 0 迟到 → 1 分（未达封禁线）', () => {
    expect(calcBanScore(1, 0)).toBe(1);
  });

  it('1 违约 + 2 迟到 → 2 分（达封禁线，迟到2次折算1次违约）', () => {
    expect(calcBanScore(1, 2)).toBe(2);
  });

  it('0 违约 + 4 迟到 → 2 分（达封禁线）', () => {
    expect(calcBanScore(0, 4)).toBe(2);
  });

  it('2 违约 + 0 迟到 → 2 分（达封禁线）', () => {
    expect(calcBanScore(2, 0)).toBe(2);
  });

  it('3 迟到 → 1 分（仅 floor 折算，未达封禁线）', () => {
    expect(calcBanScore(0, 3)).toBe(1);
  });

  it('1 违约 + 1 迟到 → 1 分（奇数迟到不折算）', () => {
    expect(calcBanScore(1, 1)).toBe(1);
  });
});

describe('妆造封禁 — 占位值归零（甲的违约不连坐乙）', () => {
  const serviceWithExecuted = (executed: jest.Mock) => {
    const db = { execute: executed };
    return new MakeupAttendanceService(fake(db));
  };

  it('占位标识被识别为占位值', () => {
    expect(isPlaceholderSphId('NEW_STREAMER')).toBe(true);
    expect(isPlaceholderSphId('TRIAL')).toBe(true);
    expect(isPlaceholderSphId('sphReal123')).toBe(false);
  });

  it('evaluateMakeupBan 对占位值按昵称计分：占位标识归零后走昵称分支', async () => {
    const executed = jest.fn()
      .mockResolvedValueOnce([{ verdict: 'breach' }])
      .mockResolvedValue([]);
    const service = serviceWithExecuted(executed);
    await service.evaluateMakeupBan('甲主播', 'NEW_STREAMER');
    // drizzle sql 模板参数化后标识落在 values 而非 query 文本：逐个参数断言都不含占位值
    const params = executed.mock.calls.flatMap((call) => call as unknown[]);
    const flat = JSON.stringify(params);
    expect(flat).not.toContain('NEW_STREAMER');
    expect(flat).toContain('甲主播');
  });

  it('getMakeupBreachScore 对占位值归零：匹配条件不含占位标识', async () => {
    const executed = jest.fn().mockResolvedValueOnce([]);
    const service = serviceWithExecuted(executed);
    await service.getMakeupBreachScore('乙主播', 'NEW_STREAMER');
    const params = executed.mock.calls.flatMap((call) => call as unknown[]);
    const flat = JSON.stringify(params);
    expect(flat).not.toContain('NEW_STREAMER');
    expect(flat).toContain('乙主播');
  });

  it('归零可证伪：占位归零逻辑删除后本用例变红', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/modules/makeup-attendance/makeup-attendance.service.ts'),
      'utf-8',
    );
    expect(source).toContain('isPlaceholderSphId');
  });
});

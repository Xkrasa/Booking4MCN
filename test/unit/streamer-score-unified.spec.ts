import {
  computeStreamerCompositeScore,
  isNoWarehouseScore,
  normalizeAnchorLevel,
  MISSING_WAREHOUSE_SCORE,
  NO_WAREHOUSE_SCORE,
} from '@shared/streamer-score';
import {
  resolveReplacementOutcome,
  resolveReplacementOutcomeWithDataPresence,
} from '@shared/replacement';

describe('computeStreamerCompositeScore — 统一综合评分纯函数 (P2-1)', () => {
  it('超头部主播 + 全约 + 30天全勤 + 0次违约 应当得满分 100 且评级为 S', () => {
    const res = computeStreamerCompositeScore({
      level: '超头部',
      signStatus: '全约',
      liveDays: 25,
      lateCount: 0,
    });
    expect(res.score).toBe(100);
    expect(res.grade).toBe('S');
    expect(res.levelScore).toBe(100);
    expect(res.signScore).toBe(100);
    expect(res.stabilityScore).toBe(100);
    expect(res.keepScore).toBe(100);
  });

  it('头部主播 + 未签约 + 18天 + 1次迟到 应当计算正确加权得分', () => {
    // 80*0.4(32) + 70*0.3(21) + 70*0.15(10.5) + 100*0.15(15) = 78.5 -> 79 分 (A)
    const res = computeStreamerCompositeScore({
      level: '头部',
      signStatus: '未签约',
      liveDays: 18,
      lateCount: 1,
    });
    expect(res.score).toBe(79);
    expect(res.grade).toBe('A');
  });

  it('多次违约 (>=4次) 守约分应当降为 30', () => {
    const res = computeStreamerCompositeScore({
      level: '普通',
      signStatus: '未签约',
      liveDays: 10,
      lateCount: 5,
    });
    // 40*0.4(16) + 70*0.3(21) + 40*0.15(6) + 30*0.15(4.5) = 47.5 -> 48 分 (C)
    expect(res.keepScore).toBe(30);
    expect(res.score).toBe(48);
    expect(res.grade).toBe('C');
  });

  it('仅传入月流水与扣点率时应正确兼容换算', () => {
    const res = computeStreamerCompositeScore({
      monthlyRevenue: 100000,
      deductionRate: 0.1,
    });
    // levelScore=100 (40%), signScore=90 (30%), stabilityScore=40 (15%), keepScore=100 (15%)
    // 100*0.4(40) + 90*0.3(27) + 40*0.15(6) + 100*0.15(15) = 88 分 (S)
    expect(res.score).toBe(88);
    expect(res.grade).toBe('S');
  });

  it('数仓带后缀等级与短名等级算出同一分数（真实样例）', () => {
    const suffixed = computeStreamerCompositeScore({
      level: '超头部主播',
      signStatus: '全约',
      liveDays: 25,
      lateCount: 0,
    });
    const short = computeStreamerCompositeScore({
      level: '超头部',
      signStatus: '全约',
      liveDays: 25,
      lateCount: 0,
    });
    expect(suffixed.score).toBe(short.score);
    expect(suffixed.score).toBe(100);
    expect(suffixed.grade).toBe('S');
    expect(normalizeAnchorLevel('头部主播')).toBe('头部');
    expect(normalizeAnchorLevel('普通')).toBe('普通');
  });

  it('头部带后缀主播可达 S（失真修复后天花板打开）', () => {
    const res = computeStreamerCompositeScore({
      level: '头部主播',
      signStatus: '全约',
      liveDays: 25,
      lateCount: 0,
    });
    // 80*0.4(32) + 100*0.3(30) + 100*0.15(15) + 100*0.15(15) = 92 分 (S)
    expect(res.score).toBe(92);
    expect(res.grade).toBe('S');
  });

  it('无数据标记与 0 分可区分', () => {
    expect(isNoWarehouseScore(NO_WAREHOUSE_SCORE)).toBe(true);
    expect(isNoWarehouseScore(0)).toBe(false);
    expect(
      resolveReplacementOutcomeWithDataPresence({
        newScore: 0,
        occupantScores: [0],
        duration: 3,
        hasNewScore: false,
        occupantHasScore: [true],
      }),
    ).toBe('no_data');
    expect(
      resolveReplacementOutcomeWithDataPresence({
        newScore: 0,
        occupantScores: [0],
        duration: 3,
        hasNewScore: true,
        occupantHasScore: [true],
      }),
    ).toBe(resolveReplacementOutcome({ newScore: 0, occupantScores: [0], duration: 3 }));
  });

  it('查不到数仓评分按 -1 分：既抢不动、也守不住', () => {
    expect(MISSING_WAREHOUSE_SCORE).toBe(-1);
    // 无数据新预约抢 0 分占用方：-1 不严格高于 0，恒被拒绝
    expect(
      resolveReplacementOutcome({
        newScore: MISSING_WAREHOUSE_SCORE,
        occupantScores: [0],
        duration: 3,
      }),
    ).toBe('reject_score');
    // 0 分新预约抢 -1 分占用方：0 严格高于 -1，可置换
    expect(
      resolveReplacementOutcome({
        newScore: 0,
        occupantScores: [MISSING_WAREHOUSE_SCORE],
        duration: 3,
      }),
    ).toBe('replace');
  });
});

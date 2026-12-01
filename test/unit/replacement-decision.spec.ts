import { resolveReplacementOutcome, summarizeOccupantScores } from '@shared/replacement';

/**
 * 置换判定：评分门槛 + 超长时段风控。直播与妆造共享同一套门槛比较，
 * 域特有的守卫（妆造「新主播无评分」）留在各自调用方。
 */
describe('resolveReplacementOutcome — 置换判定', () => {
  it('评分未高于占用方时拒绝替换（等分也算未高于）', () => {
    expect(resolveReplacementOutcome({ newScore: 70, occupantScores: [80], duration: 3 })).toBe(
      'reject_score',
    );
    expect(resolveReplacementOutcome({ newScore: 80, occupantScores: [80], duration: 3 })).toBe(
      'reject_score',
    );
  });

  it('评分严格高于每一个占用方且时长正常时允许替换', () => {
    expect(resolveReplacementOutcome({ newScore: 90, occupantScores: [80], duration: 3 })).toBe(
      'replace',
    );
    expect(resolveReplacementOutcome({ newScore: 90, occupantScores: [80, 85], duration: 6 })).toBe(
      'replace',
    );
    expect(resolveReplacementOutcome({ newScore: 90, occupantScores: [80], duration: 1 })).toBe(
      'replace',
    );
  });

  it('评分胜出但超过 6 小时时禁止自动置换，强制走审批', () => {
    expect(resolveReplacementOutcome({ newScore: 90, occupantScores: [80], duration: 7 })).toBe(
      'reject_long_duration',
    );
    expect(resolveReplacementOutcome({ newScore: 99, occupantScores: [0], duration: 24 })).toBe(
      'reject_long_duration',
    );
  });

  it('评分不足且超长时优先返回评分不足（判定顺序被锁定）', () => {
    expect(resolveReplacementOutcome({ newScore: 50, occupantScores: [80], duration: 8 })).toBe(
      'reject_score',
    );
  });

  it('没有可比较的占用方时允许替换（妆造域：占用方无评分，优先级低）', () => {
    expect(resolveReplacementOutcome({ newScore: 60, occupantScores: [], duration: 1.5 })).toBe(
      'replace',
    );
  });
});

describe('summarizeOccupantScores — 占用方评分汇总（预检/锁内共用）', () => {
  it('空数组：scores 为空、maxScore=-1、maxEntry=undefined', () => {
    expect(summarizeOccupantScores([], (c: { s: number }) => c.s)).toEqual({
      scores: [],
      maxScore: -1,
      maxEntry: undefined,
    });
  });

  it('保留入参顺序的 scores，并给出最高分与其条目身份', () => {
    const entries = [{ id: 'a', s: 70 }, { id: 'b', s: 90 }, { id: 'c', s: 80 }];
    const r = summarizeOccupantScores(entries, (e) => e.s);
    expect(r.scores).toEqual([70, 90, 80]);
    expect(r.maxScore).toBe(90);
    expect(r.maxEntry).toEqual({ id: 'b', s: 90 });
  });

  it('同分保留先出现者（严格 > 求 max）', () => {
    const entries = [{ id: 'first', s: 90 }, { id: 'second', s: 90 }];
    expect(summarizeOccupantScores(entries, (e) => e.s).maxEntry?.id).toBe('first');
  });

  it('全部 -1（无数仓评分）时 maxEntry 为第一条、maxScore 为 -1', () => {
    const entries = [{ id: 'a', s: -1 }, { id: 'b', s: -1 }];
    const r = summarizeOccupantScores(entries, (e) => e.s);
    expect(r.maxScore).toBe(-1);
    expect(r.maxEntry?.id).toBe('a');
  });

  it('scoreOf 回调可携带副作用（逐条 warn），且被逐条调用', () => {
    const seen: string[] = [];
    const entries = [{ id: 'a', s: 1 }, { id: 'b', s: 2 }];
    summarizeOccupantScores(entries, (e) => {
      seen.push(e.id);
      return e.s;
    });
    expect(seen).toEqual(['a', 'b']);
  });
});

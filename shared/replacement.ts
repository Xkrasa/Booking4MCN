/**
 * 置换判定 —— 直播与妆造共享的评分门槛，外加「超长时段禁止自动置换」的风控边界。
 *
 * - `reject_score`：新预约评分未严格高于任何占用方（含等分），无法抢占；
 * - `reject_long_duration`：超过配置的置换最大时长（默认 6 小时）时不允许通过评分抢占替换，必须走管理员审批；
 * - `replace`：评分胜出且非超长时段，允许替换。
 * - `no_data`：任一方无数仓评分数据（与 0 分不同），本批次只做区分与打点，
 *   回退本地档案或转人工待业务确认后另起批次。
 *
 * 判定顺序被测试锁定：评分不足与超长同时成立时，先返回 `reject_score`.
 */
export interface ReplacementInput {
  /** 查不到数仓评分的一方传 MISSING_WAREHOUSE_SCORE（-1）：低于一切真实分数 */
  newScore: number;
  /** 占用方各自的综合评分；空数组表示没有可比较的占用方 */
  occupantScores: number[];
  /** 新预约时长（小时） */
  duration: number;
  /** 自动置换允许的最大时长；默认保持既有 6 小时边界。 */
  maxDurationHours?: number;
}

export type ReplacementOutcome = 'replace' | 'reject_score' | 'reject_long_duration' | 'no_data';

export function resolveReplacementOutcome(input: ReplacementInput): ReplacementOutcome {
  const maxOccupantScore = input.occupantScores.length > 0 ? Math.max(...input.occupantScores) : -1;
  if (input.newScore <= maxOccupantScore) {
    return 'reject_score';
  }
  if (input.duration > (input.maxDurationHours ?? 6)) {
    return 'reject_long_duration';
  }
  return 'replace';
}

/**
 * 汇总占用方评分：返回评分数组、最高分与最高分条目。
 *
 * 供「预检快照」与「锁内复查」两处共用——两处循环形状相同，
 * 但锁内还需要「最高分那条」的**身份**来写冲突日志（partyA/loser），所以不能只
 * 回分数数组。
 *
 * 语义约定（与原两处循环逐行等价）：
 * - 严格 `>` 求 max：同分保留**先出现**的条目；
 * - 全部 MISSING_WAREHOUSE_SCORE（-1）时 maxEntry 为第一条、maxScore 为 -1；
 * - 空数组返回 `{ scores: [], maxScore: -1, maxEntry: undefined }`。
 * `scoreOf` 可以是带副作用的回调（如逐条 warn 无数仓评分），与原预检循环一致。
 */
export interface OccupantScoreSummary<T> {
  scores: number[];
  maxScore: number;
  maxEntry: T | undefined;
}

export function summarizeOccupantScores<T>(
  entries: readonly T[],
  scoreOf: (entry: T) => number,
): OccupantScoreSummary<T> {
  const scores: number[] = [];
  let maxScore = -1;
  let maxEntry: T | undefined;
  for (const entry of entries) {
    const s = scoreOf(entry);
    scores.push(s);
    if (maxEntry === undefined || s > maxScore) {
      maxScore = s;
      maxEntry = entry;
    }
  }
  return { scores, maxScore, maxEntry };
}

/**
 * 带无数据区分的置换判定：任一方无数仓评分数据时返回 `no_data`，
 * 调用方据此打点并保持现有回退语义（不改变放行/拒绝结果）。
 */
export function resolveReplacementOutcomeWithDataPresence(input: ReplacementInput & {
  hasNewScore: boolean;
  occupantHasScore: boolean[];
}): ReplacementOutcome {
  if (!input.hasNewScore || input.occupantHasScore.some((v) => !v)) {
    return 'no_data';
  }
  return resolveReplacementOutcome(input);
}

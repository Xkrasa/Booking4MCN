import type { StreamerScore, Grade } from '@shared/api.interface';
import { getBeijingDateStr, getLastNaturalMonthRange } from '@shared/booking-window';

export type StreamerListItem = Pick<StreamerScore, 'sphId' | 'nickname' | 'compositeScore'>;

export type StreamerScoreDetail = Pick<
  StreamerScore,
  'nickname' | 'compositeScore' | 'grade' | 'monthlyRevenue'
>;

export interface ImportScoresItem {
  nickname: string;
  sphId: string;
  operator: string;
  deductionRate: number;
  monthlyRevenue: number;
}

export interface ImportScoresResponse {
  success: boolean;
  updatedCount: number;
  message: string;
}

/**
 * 手动触发数仓同步的受理结果。
 *
 * 全量同步（2.4 万+ 行）耗时超过网关超时，接口已改为只受理、后台执行；
 * 是否真的完成看 `GET /api/admin/sync-info` 的 lastSyncTime 是否推进。
 */
export interface TriggerWarehouseSyncResponse {
  accepted: boolean;
  message: string;
}

/**
 * 月流水快照所属月份（YYYY-MM）：口径为「同步时刻所在月的上一自然月」，
 * 以最近一次评分同步时刻为准，避免读取时的当前日期与快照月份错位。
 * 从未同步时回退到今天所在月的上一自然月。
 */
export function resolveSnapshotRevenueMonth(
  lastSyncAt: Date | null,
): string {
  const refDate = lastSyncAt
    ? getBeijingDateStr(lastSyncAt)
    : getBeijingDateStr();
  return getLastNaturalMonthRange(refDate).month;
}

export const WAREHOUSE_SYNC_DATASETS = ['scores', 'weekly_revenue'] as const;
export type WarehouseSyncDataset = (typeof WAREHOUSE_SYNC_DATASETS)[number];
export type WarehouseSyncStatus = 'success' | 'failed';

export interface WarehouseSyncDatasetInfo {
  dataset: WarehouseSyncDataset;
  lastSyncTime: string | null;
  status: WarehouseSyncStatus | null;
  message: string | null;
}

export interface DashboardRanking {
  sphId: string;
  nickname: string;
  compositeScore: number;
  monthlyRevenue: number;
  grade: Grade;
  rank: number;
}

export interface DailyStat {
  date: string;
  totalBookings: number;
  activeStreamers: number;
}

export interface DashboardResponse {
  rankings: DashboardRanking[];
  dailyStats: DailyStat[];
  /** 主播月流水快照所属月份（YYYY-MM，上一个自然月） */
  revenueMonth: string;
}

/** 主播周流水排名项 */
export interface WeeklyRevenueRanking {
  sphId: string;
  nickname: string;
  /** 本周（周一到周日）流水合计（元） */
  weeklyRevenue: number;
  /** 本周总直播时长（有效开播小时合计） */
  weeklyDuration: number;
  /** 数仓未配置/返回空时按「月流水÷4」折算的估算标记 */
  isEstimated?: boolean;
  rank: number;
}

/** 运营组看板：组内单个主播的预约与实播数据 */
export interface OperatorGroupStreamer {
  sphId: string;
  nickname: string;
  /** 发起预约的运营名（取该主播周期内最新一条预约的运营） */
  operatorName: string;
  /** 周期内流水合计（元） */
  revenue: number;
  /** 周期内有效开播时长合计（小时） */
  duration: number;
}

/** 运营组看板：单个运营组的汇总统计 */
export interface OperatorGroupStat {
  /** 组名（来自数仓 group_department_name） */
  groupName: string;
  /** 周期内发起过预约的运营名单 */
  operators: string[];
  /** 周期内被预约的去重主播数 */
  streamerCount: number;
  /** 周期内总流水（元） */
  totalRevenue: number;
  /** 周期内总有效开播时长（小时） */
  totalDuration: number;
  /** 组内主播名单（按流水降序） */
  streamers: OperatorGroupStreamer[];
}

export type OperatorGroupDimension = 'day' | 'week' | 'month';

/** 运营组看板响应（日/周/月维度） */
export interface OperatorGroupDashboardResponse {
  dimension: OperatorGroupDimension;
  /** 周期起止（YYYY-MM-DD，含端点） */
  periodStart: string;
  periodEnd: string;
  /** 数仓不可用时为 false，此时组列表为空 */
  warehouseAvailable: boolean;
  groups: OperatorGroupStat[];
}

/** 主播综合评分维度输入 */
export interface StreamerScoreDimensions {
  level?: string;         // 超头部/头部/成材/核心/普通（数仓来值带「主播」后缀，由 normalizeAnchorLevel 归一）
  signStatus?: string;    // 全约/网签/未签约
  liveDays?: number;      // 近30天有效天数
  lateCount?: number;     // 累计迟到违约次数
  monthlyRevenue?: number;// 月度流水（元）
  deductionRate?: number; // 扣点率 (0~1)
}

/**
 * 数仓主播等级归一化：外部表 anchor_level 带「主播」后缀
 * （超头部主播/头部主播/成材主播/核心主播/普通主播），评分函数只认短名。
 * 去后缀后两种写法算出同一分数；未知值原样返回，由调用方兜底。
 */
export function normalizeAnchorLevel(level?: string | null): string {
  const key = (level ?? '').trim();
  if (key.endsWith('主播') && key.length > 2) {
    return key.slice(0, -2);
  }
  return key;
}

/**
 * 查不到数仓评分的主播按该值参与置换判定（2026-09-21 业务方拍板）：
 * 低于一切真实分数（真实下限 0 分），既抢不动别人的档、也守不住自己的档。
 * 它不是「0 分用户」，调用方不得再用 `?? 0` 抹平两者，打点时也要区分上报。
 */
export const MISSING_WAREHOUSE_SCORE = -1;

/** 无数仓评分数据：与「分数为 0」分开表达，调用方不得再用 `?? 0` 抹平两者 */
export const NO_WAREHOUSE_SCORE: unique symbol = Symbol('NO_WAREHOUSE_SCORE');
export type WarehouseScore = number | typeof NO_WAREHOUSE_SCORE;

export function isNoWarehouseScore(v: WarehouseScore): v is typeof NO_WAREHOUSE_SCORE {
  return v === NO_WAREHOUSE_SCORE;
}

/**
 * 统一综合评分计算纯函数（P2-1 评分引擎单一可信源 Single Source of Truth）
 *
 * 公式：流水得分(40%) + 签约得分(30%) + 稳定性得分(15%) + 守约得分(15%)
 * 等级：>=85=S / >=70=A / >=55=B / <55=C
 */
export function computeStreamerCompositeScore(dim: StreamerScoreDimensions): {
  score: number;
  grade: Grade;
  levelScore: number;
  signScore: number;
  stabilityScore: number;
  keepScore: number;
} {
  // 1. 流水得分（40%）：优先按 level 等级分段，若无 level 则按月流水换算
  let levelScore = 40;
  const level = normalizeAnchorLevel(dim.level);
  if (level === '超头部') levelScore = 100;
  else if (level === '头部') levelScore = 80;
  else if (level === '成材') levelScore = 70;
  else if (level === '核心') levelScore = 60;
  else if (level === '普通') levelScore = 40;
  else if (dim.monthlyRevenue !== undefined) {
    levelScore = Math.min((dim.monthlyRevenue / 100000) * 100, 100);
  }

  // 2. 签约得分（30%）：全约/网签=100，未签约/其他=70；若有扣点率辅助换算
  let signScore = 70;
  const sign = (dim.signStatus ?? '').trim();
  if (sign === '全约' || sign === '网签' || sign === '已签约') {
    signScore = 100;
  } else if (dim.deductionRate !== undefined) {
    signScore = (1 - dim.deductionRate) * 100;
  }

  // 3. 稳定性得分（15%）：有效天数 >=22天=100，>=15天=70，其他=40
  let stabilityScore = 40;
  const days = dim.liveDays ?? 0;
  if (days >= 22) stabilityScore = 100;
  else if (days >= 15) stabilityScore = 70;

  // 4. 守约得分（15%）：迟到/违约 <2次=100，>=2次=60，>=4次=30
  let keepScore = 100;
  const late = dim.lateCount ?? 0;
  if (late >= 4) keepScore = 30;
  else if (late >= 2) keepScore = 60;

  const score = Math.round(
    levelScore * 0.4 +
    signScore * 0.3 +
    stabilityScore * 0.15 +
    keepScore * 0.15
  );

  const grade: Grade = score >= 85 ? 'S' : score >= 70 ? 'A' : score >= 55 ? 'B' : 'C';

  return {
    score,
    grade,
    levelScore,
    signScore,
    stabilityScore,
    keepScore,
  };
}


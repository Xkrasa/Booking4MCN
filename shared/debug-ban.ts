
/**
 * 爽约封禁的阶梯与生效判定（ADR-0003/0013）。
 *
 * 为什么独立成文件：封禁是「运营维度的准入限制」，与档期几何、调试人群、确认流程没有耦合；
 * 业务方改阶梯（2/4/6 → 别的档位）时希望一屏看完，而不是在千行文件里找。
 */

const DAY_MS = 86400000;
/* ============================================================
 * 爽约封禁阶梯与申诉
 * ============================================================ */

/** 封禁档位 */
export type DebugBanTier = 'week_1' | 'week_2' | 'permanent';

export const DEBUG_BAN_TIER_LABELS: Record<DebugBanTier, string> = {
  week_1: '封禁 1 周',
  week_2: '封禁 2 周',
  permanent: '永久封禁',
};

/** 各档位时长（天）；永久档为 null（只能人工解除） */
export const DEBUG_BAN_TIER_DAYS: Record<DebugBanTier, number | null> = {
  week_1: 7,
  week_2: 14,
  permanent: null,
};

/** 阶梯阈值：累计爽约**首次命中**时触发对应档位 */
export const DEBUG_BAN_THRESHOLDS = [2, 4, 6] as const;

export type DebugBanThreshold = (typeof DEBUG_BAN_THRESHOLDS)[number];

export const DEBUG_BAN_THRESHOLD_TIERS: Record<
  DebugBanThreshold,
  DebugBanTier
> = {
  2: 'week_1',
  4: 'week_2',
  6: 'permanent',
};

export type DebugBanStatus = 'active' | 'lifted';

export type DebugAppealStatus = 'none' | 'pending' | 'approved' | 'rejected';

/**
 * 累计爽约数命中的**最高**阈值；未达 2 次返回 null。
 * 每个阈值对同一运营只触发一次（由「运营 + 阈值」唯一约束保证），
 * 因此调用方需与已存在的封禁记录比对，仅在尚未触发该阈值时新建。
 */
export function resolveDebugBanThreshold(
  strikeCount: number,
): DebugBanThreshold | null {
  let hit: DebugBanThreshold | null = null;
  for (const threshold of DEBUG_BAN_THRESHOLDS) {
    if (strikeCount >= threshold) hit = threshold;
  }
  return hit;
}

/** 累计爽约数对应的封禁档位；未达阈值返回 null */
export function resolveDebugBanTier(strikeCount: number): DebugBanTier | null {
  const threshold = resolveDebugBanThreshold(strikeCount);
  return threshold === null ? null : DEBUG_BAN_THRESHOLD_TIERS[threshold];
}

/**
 * 封禁是否当前生效（**纯派生**，不依赖任何解封动作）：
 *  - 已被人工解除 → 不生效；
 *  - 永久档 → 生效（只能人工解除）；
 *  - 定时档 → 「封禁起始时间 + 期限 > 当前时间」才生效，到期自然失效。
 */
export function isDebugBanActive(
  ban: {
    tier: DebugBanTier;
    status: DebugBanStatus | string;
    bannedAt: string | number | Date;
  },
  nowMs?: number,
): boolean {
  if (ban.status !== 'active') return false;
  const days = DEBUG_BAN_TIER_DAYS[ban.tier];
  // 永久档或未知档位均按保守生效处理，避免 undefined * DAY_MS 产生 NaN 导致 fail-open
  if (days === null || typeof days !== 'number') return true;
  const startMs =
    ban.bannedAt instanceof Date
      ? ban.bannedAt.getTime()
      : new Date(ban.bannedAt).getTime();
  if (Number.isNaN(startMs)) return false;
  return (nowMs ?? Date.now()) < startMs + days * DAY_MS;
}

/** 下一档尚未达到的阈值；已满 6 次返回 null（不再有更高档） */
export function nextDebugBanThreshold(
  strikeCount: number,
): DebugBanThreshold | null {
  return DEBUG_BAN_THRESHOLDS.find((threshold) => strikeCount < threshold) ?? null;
}

/**
 * 定时档的解封时刻；永久档返回 null（只能人工解除）。
 * 与 `isDebugBanActive` 同一套基准，供展示"封禁至 X 日"使用。
 */
export function getDebugBanUntilMs(ban: {
  tier: DebugBanTier;
  bannedAt: string | number | Date;
}): number | null {
  const days = DEBUG_BAN_TIER_DAYS[ban.tier];
  if (days === null) return null;
  const startMs =
    ban.bannedAt instanceof Date
      ? ban.bannedAt.getTime()
      : new Date(ban.bannedAt).getTime();
  return Number.isNaN(startMs) ? null : startMs + days * DAY_MS;
}

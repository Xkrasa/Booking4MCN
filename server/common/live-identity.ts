import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import { liveBooking } from '@server/database/schema';
import { isPlaceholderSphId, PLACEHOLDER_SPH_IDS } from '@shared/live-booking';

/**
 * 「这条直播预约属于这个主播吗」的匹配条件 —— 妆造资格（预检/创建）与直播妆造联动
 * 共用这一份，避免又长出「预检说没有、接口却能创建」的口径分叉。
 *
 * 口径：
 * - **存了真实 SphID 的预约只按 ID 匹配**（签约主播必须 ID 一致，不串同名）；
 * - **占位 SphID 的记录降级按昵称匹配**：新主播首次预约时数仓还没有 `platform_code`，
 *   入口只能手填昵称，写入侧落 `NEW_STREAMER`（试播落 `TRIAL`、管理员补录落 `SPH_ADMIN`）。
 *   数仓回填真实 SphID 后若仍严格要求 ID 相等，就会撞上「直播预约明明存在，妆造却说没有」
 *   ——2026-10-19 线上实例（主播甲808）。占位值本来就不承担身份（见 `isPlaceholderSphId`）。
 * - 只给昵称（没选主播）是页面允许的提交形态，此时整体按昵称匹配、不加占位值限制。
 *
 * 不要换成 `streamerMatchCondition`：它的昵称兜底带 `sph_id IS NULL` 前置，而
 * `live_booking.streamer_sph_id` 是 NOT NULL 列，那条分支对本表恒为假。
 */
export function liveBookingStreamerIdentity(
  sphId: string | null | undefined,
  nickname: string | null | undefined,
): SQL | undefined {
  const rawSphId = (sphId ?? '').trim();
  const keySphId = isPlaceholderSphId(rawSphId) ? '' : rawSphId;
  const keyNickname = (nickname ?? '').trim();
  if (!keySphId) {
    return keyNickname ? eq(liveBooking.streamerNickname, keyNickname) : undefined;
  }
  return or(
    eq(liveBooking.streamerSphId, keySphId),
    keyNickname
      ? and(
          inArray(liveBooking.streamerSphId, [...PLACEHOLDER_SPH_IDS]),
          eq(liveBooking.streamerNickname, keyNickname),
        )
      : undefined,
  );
}

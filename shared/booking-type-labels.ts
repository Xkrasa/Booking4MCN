/**
 * 预约类型语义词表（shared 层仅放语义 label；
 * Tailwind 样式常量必须留在 client 侧，Tailwind 只扫描 client/src/**）。
 */

/** 直播预约类型徽标文案（bookingType 历史值缺失时兜底 streamer；short_video 为预留值，当前写入侧未使用） */
export const LIVE_BOOKING_TYPE_LABELS: Record<string, string> = {
  streamer: '正常入会',
  trial: '新人试播',
  // ⚠️ 与「调试预约」不是一回事：这里指**在直播间内**的调试／彩排（占用直播间），
  // 而「调试预约」占用的是调试师档期。文案必须能区分，否则运营会把两者混为一谈。
  debug: '直播间调试/彩排',
  short_video: '短视频',
};

/** 统一兜底：未知/缺失类型按正式预约处理 */
export const BOOKING_TYPE_FALLBACK = 'streamer';

/**
 * 直播预约类型 → 徽标文案。
 *
 * 妆造预约的类型文案**不在这里**：它随 `MakeupBookingType`（三个值，含 `short_video`）
 * 定义在 `shared/makeup-booking.ts` 的 `MAKEUP_BOOKING_TYPE_LABELS`，是妆造域的唯一来源。
 * 历史上本文件曾持有一份只含 streamer/trial 的妆造 map，与上述来源文案不一致、
 * 且会让 `short_video` 兜底成正式妆造，已删除（2026-09-16）。
 */
export function resolveLiveBookingTypeLabel(
  bookingType: string | null | undefined,
): string {
  const type = bookingType ?? BOOKING_TYPE_FALLBACK;
  return (
    LIVE_BOOKING_TYPE_LABELS[type] ?? LIVE_BOOKING_TYPE_LABELS[BOOKING_TYPE_FALLBACK]
  );
}

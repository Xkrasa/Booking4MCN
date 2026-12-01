/**
 * 整点小时格式化（`HH:00`）。
 *
 * 默认对 24 取模（`24 -> 00:00`，与直播间大屏 / 周预约明细一致）；
 * `keep24 = true` 时保留 `24:00`（用于封禁违规时段等按当日结束展示的场景）。
 */
export function formatHour(hour: number, keep24 = false): string {
  const normalized = keep24 && hour === 24 ? 24 : hour % 24;
  return `${String(normalized).padStart(2, '0')}:00`;
}

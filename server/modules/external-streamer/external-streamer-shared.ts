/**
 * 数仓字段的小工具：两个以上文件都要用，且**不能放在 service 里**——
 * `external-streamer-rank` 由 service 导入，反向再导入 service 会形成运行时循环。
 */

/**
 * 数仓 `platform_code` 可能带前后空白，作为 Map key 或落库主键前必须归一化，
 * 否则写入侧 trim、读取侧未 trim 会让同一主播取不到流水。
 */
export function normalizeSphId(value: unknown): string {
  return String(value ?? '').trim();
}

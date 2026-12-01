/**
 * 直播间名称规范化（前后端共用）
 *
 * 背景：运营在后台录入的直播间名称格式不统一，如：
 *   - B13楼（B1）   全角括号
 *   - B13楼（B1)    全角左括号 + 半角右括号
 *   - B13楼-B2      带「楼」字 + 连字符
 *   - B13-B3        无「楼」字
 *   - B12-A1        标准格式（目标）
 *
 * 统一为目标格式：`B{楼号}-{区块号}`，如 `B12-A1`、`B13-B1`。
 */

/** 提取「B{楼号}」部分，如 B13、B12 */
const FLOOR_RE = /B\s*(\d+)/i;

/** 提取区块号（主楼内的分区，如 A1、B1、A2），允许末尾带全/半角括号 */
const BLOCK_RE = /([A-Za-z]\d+)\s*[)）]?$/;

/**
 * 将任意直播间名称规范化为 `B{楼号}-{区块号}` 格式。
 * 无法解析时原样返回。
 */
export function normalizeRoomName(name: string): string {
  if (!name) return name;
  const trimmed = name.trim();
  const floorMatch = FLOOR_RE.exec(trimmed);
  if (!floorMatch) return trimmed;
  const floor = `B${floorMatch[1]}`;
  const blockMatch = BLOCK_RE.exec(trimmed);
  if (!blockMatch) return trimmed;
  const block = blockMatch[1].toUpperCase();
  return `${floor}-${block}`;
}

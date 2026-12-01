import { MAKEUP_ARTIST_OPTIONS } from './makeup-booking';

/**
 * 妆造工位名的解析与归一（前后端共用）。
 *
 * 名册里「负责工位」以逗号串存储（如 `妆造师A,妆造师B`）：工位是固定实体、人可轮换，
 * 换人只改这条登记，不动历史预约里的工位名。归属判定见 `@server/common/artist-slot`。
 */
const SLOT_SEPARATOR = /[,，、]/u;

/** 把逗号串解析成工位名数组（去空、去重，保留输入顺序） */
export function parseArtistSlots(value?: string | null): string[] {
  const raw = (value ?? '').trim();
  if (!raw) return [];
  const seen = new Set<string>();
  for (const item of raw.split(SLOT_SEPARATOR)) {
    const slot = item.trim();
    if (slot) seen.add(slot);
  }
  return [...seen];
}

/** 只保留合法工位名，并按 `MAKEUP_ARTIST_OPTIONS` 的顺序归一成逗号串 */
export function normalizeArtistSlots(value?: string | null): string {
  const picked = new Set(parseArtistSlots(value));
  return MAKEUP_ARTIST_OPTIONS.filter((slot) => picked.has(slot)).join(',');
}

/** 不在 `MAKEUP_ARTIST_OPTIONS` 里的工位名，供保存前报错用 */
export function invalidArtistSlots(value?: string | null): string[] {
  return parseArtistSlots(value).filter(
    (slot) => !MAKEUP_ARTIST_OPTIONS.includes(slot),
  );
}

import type { StaffRecord } from './staff-registry';
import { parseArtistSlots } from '@shared/artist-slot';

/**
 * 妆造工位归属判定（单一实现，服务端专用）。
 *
 * 妆造预约落库的 `artist_name` 是**工位名**（`妆造师A` / `妆造师B`），名册里存的是**人名**。
 * 谁负责哪个工位登记在 `staff.artist_slots`。判定必须同时认「人名」与「负责工位」两种写法，
 * 否则妆造师无法录入本人负责工位的考勤与妆造图。
 */
export function isOwnArtistSlot(
  record: Pick<StaffRecord, 'name' | 'artistSlots'> | null | undefined,
  artistName: string,
): boolean {
  const target = (artistName ?? '').trim();
  if (!target || !record) return false;
  if ((record.name ?? '').trim() === target) return true;
  return parseArtistSlots(record.artistSlots).includes(target);
}

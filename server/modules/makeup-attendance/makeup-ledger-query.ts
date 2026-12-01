import type { PostgresJsDatabase } from '@server/platform';
import { sql } from 'drizzle-orm';
import { isPlaceholderSphId } from '@shared/live-booking';
import {
  calcBanScore,
  type MakeupStreamerLedgerRecord,
  type MakeupStreamerLedgerResponse,
} from '@shared/makeup-booking';
import { streamerMatchCondition } from '@server/common/streamer-match';
import { escapeLikeKeyword } from '@server/modules/external-streamer/warehouse-gateway';

const EMPTY_RESPONSE: MakeupStreamerLedgerResponse = {
  found: false,
  nickname: '',
  sphId: '',
  banned: false,
  bannedLabel: '',
  totalBreach: 0,
  totalLate: 0,
  banScore: 0,
  records: [],
};

function normalizeSphId(sphId?: string | null): string {
  const clean = (sphId ?? '').trim();
  return isPlaceholderSphId(clean) ? '' : clean;
}

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * 妆造域主播履约台账：按昵称或 SphID 查该主播全历史妆造迟到/违约场次（含已豁免）
 * 及当前妆造自动封禁 / 管理员手动全站封禁状态。
 */
export async function getMakeupStreamerLedger(
  db: PostgresJsDatabase,
  rawKeyword: string,
): Promise<MakeupStreamerLedgerResponse> {
  const keyword = (rawKeyword ?? '').trim();
  if (!keyword) return { ...EMPTY_RESPONSE };

  // 1. 解析主播身份（优先精确命中妆造预约或封禁表，再降级模糊匹配）
  const likePattern = `%${escapeLikeKeyword(keyword)}%`;
  const identityRows = (await db.execute(sql`
    SELECT associated_nickname AS nickname, associated_sph_id AS sph_id
    FROM makeup_booking
    WHERE associated_sph_id = ${keyword}
       OR associated_nickname = ${keyword}
    ORDER BY booking_date DESC
    LIMIT 1
  `)) as unknown as Array<{ nickname: string | null; sph_id: string | null }>;

  let nickname = (identityRows[0]?.nickname ?? '').trim();
  let sphId = normalizeSphId(identityRows[0]?.sph_id);

  if (!nickname && !sphId) {
    const fuzzyRows = (await db.execute(sql`
      SELECT associated_nickname AS nickname, associated_sph_id AS sph_id
      FROM makeup_booking
      WHERE associated_nickname ILIKE ${likePattern}
         OR associated_sph_id ILIKE ${likePattern}
      ORDER BY booking_date DESC
      LIMIT 1
    `)) as unknown as Array<{ nickname: string | null; sph_id: string | null }>;
    nickname = (fuzzyRows[0]?.nickname ?? '').trim();
    sphId = normalizeSphId(fuzzyRows[0]?.sph_id);
  }

  if (!nickname && !sphId) {
    const banIdentity = (await db.execute(sql`
      SELECT nickname, sph_id
      FROM makeup_streamer_ban
      WHERE sph_id = ${keyword}
         OR nickname = ${keyword}
         OR nickname ILIKE ${likePattern}
      ORDER BY created_at DESC
      LIMIT 1
    `)) as unknown as Array<{ nickname: string | null; sph_id: string | null }>;
    nickname = (banIdentity[0]?.nickname ?? '').trim();
    sphId = normalizeSphId(banIdentity[0]?.sph_id);
  }

  if (!nickname && !sphId) {
    return { ...EMPTY_RESPONSE };
  }

  // 2. 拉取全历史妆造非正常考勤记录（排除试播场次，保留已豁免记录）
  const attendanceWhere = streamerMatchCondition(
    'mb.associated_sph_id',
    'mb.associated_nickname',
    sphId,
    nickname,
  );
  const rows = (await db.execute(sql`
    SELECT a.booking_id, mb.booking_date, a.slot_index, mb.slot_name,
           a.artist_name, a.verdict, a.reason,
           a.waived_at, a.waived_by, a.waive_reason, a.waive_image_url
    FROM makeup_attendance a
    JOIN makeup_booking mb ON mb.id = a.booking_id
    WHERE ${attendanceWhere}
      AND mb.booking_type <> 'trial'
      AND a.verdict <> 'normal'
    ORDER BY mb.booking_date DESC, a.slot_index DESC
    LIMIT 300
  `)) as unknown as Array<{
    booking_id: string;
    booking_date: string | Date;
    slot_index: number;
    slot_name: string;
    artist_name: string;
    verdict: string;
    reason: string | null;
    waived_at: string | Date | null;
    waived_by: string | null;
    waive_reason: string | null;
    waive_image_url: string | null;
  }>;

  let totalBreach = 0;
  let totalLate = 0;
  const records: MakeupStreamerLedgerRecord[] = rows.map((r) => {
    const waived = r.waived_at != null;
    if (!waived) {
      if (r.verdict === 'breach' || r.verdict === 'no_show' || r.verdict === 'absent') {
        totalBreach += 1;
      } else if (r.verdict === 'late') {
        totalLate += 1;
      }
    }
    return {
      bookingId: r.booking_id,
      bookingDate: String(r.booking_date).slice(0, 10),
      slotIndex: r.slot_index,
      slotName: r.slot_name,
      artistName: r.artist_name,
      verdict: r.verdict,
      reason: r.reason,
      waived,
      waivedBy: r.waived_by,
      waiveReason: r.waive_reason,
      waiveImageUrl: r.waive_image_url,
      waivedAt: toIso(r.waived_at),
    };
  });

  const banScore = calcBanScore(totalBreach, totalLate);

  // 3. 查询当前妆造自动封禁 / 管理员手动全站封禁状态
  const banWhere = streamerMatchCondition('sph_id', 'nickname', sphId, nickname);
  const banRows = (await db.execute(sql`
    SELECT banned_by, ban_reason
    FROM makeup_streamer_ban
    WHERE ${banWhere}
    ORDER BY created_at DESC
    LIMIT 5
  `)) as unknown as Array<{ banned_by: string | null; ban_reason: string | null }>;

  const hasManualBan = banRows.some((b) => (b.banned_by ?? '').trim() !== '系统自动');
  const hasSystemBan = banRows.some((b) => (b.banned_by ?? '').trim() === '系统自动');

  let banned = false;
  let bannedLabel = '';
  if (hasManualBan && hasSystemBan) {
    banned = true;
    bannedLabel = `管理员手动全站封禁 + 妆造自动永久封禁（累计 ${banScore} 分）`;
  } else if (hasManualBan) {
    banned = true;
    bannedLabel = '管理员手动全站封禁（禁止直播与妆造）';
  } else if (hasSystemBan) {
    banned = true;
    bannedLabel = `妆造永久封禁（累计折算违约 ${banScore} 分）`;
  }

  return {
    found: true,
    nickname: nickname || sphId,
    sphId,
    banned,
    bannedLabel,
    totalBreach,
    totalLate,
    banScore,
    records,
  };
}

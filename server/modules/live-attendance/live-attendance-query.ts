import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { liveBooking, liveRoom } from '@server/database/schema';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { getBeijingDateStr, isValidDateStr } from '@shared/booking-window';
import { normalizeRoomName } from '@shared/room-name';
import type {
  AttendanceVerdict,
  LiveAttendanceListItem,
  LiveAttendanceListResponse,
} from '@shared/live-attendance';

function yesterdayBeijing(): string {
  return getBeijingDateStr(new Date(Date.now() - 86400000));
}

function normalizeVerdict(raw: string | null | undefined): AttendanceVerdict | null {
  if (raw === 'on_time' || raw === 'late' || raw === 'breach' || raw === 'no_show') {
    return raw;
  }
  if (raw === 'absent') {
    return 'breach';
  }
  return null;
}

/**
 * 按日期查询已确认直播预约及其考勤判定结果（管理端「直播考勤」面板）。
 * 仅覆盖主播/试播预约（跳过无主播的灯光调试）；按开始小时与直播间排序。
 */
export async function listLiveAttendanceByDate(
  db: PostgresJsDatabase,
  date?: string,
): Promise<LiveAttendanceListResponse> {
  const targetDate = (date ?? '').trim() || yesterdayBeijing();
  if (!isValidDateStr(targetDate)) {
    throw new BadRequestException('日期格式应为 YYYY-MM-DD');
  }

  const bookings = await db
    .select({
      id: liveBooking.id,
      bookingDate: liveBooking.bookingDate,
      startHour: liveBooking.startHour,
      endHour: liveBooking.endHour,
      roomName: liveRoom.name,
      streamerNickname: liveBooking.streamerNickname,
      streamerSphId: liveBooking.streamerSphId,
      operatorName: liveBooking.operatorName,
      bookingType: liveBooking.bookingType,
    })
    .from(liveBooking)
    .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
    .where(
      and(
        eq(liveBooking.bookingDate, targetDate),
        eq(liveBooking.status, 'confirmed'),
        inArray(liveBooking.bookingType, ['streamer', 'trial']),
      ),
    )
    .orderBy(asc(liveBooking.startHour), asc(liveRoom.name));

  if (bookings.length === 0) {
    return { date: targetDate, items: [] };
  }

  const bookingIds = bookings.map((b) => b.id);
  const logRows = (await db.execute(sql`
    SELECT booking_id, verdict, reason, waived_at
    FROM attendance_log
    WHERE booking_id = ANY(ARRAY[${sql.join(
      bookingIds.map((id) => sql`${id}`),
      sql`, `,
    )}]::uuid[])
  `)) as unknown as Array<{
    booking_id: string;
    verdict: string;
    reason: string | null;
    waived_at: string | Date | null;
  }>;

  const logMap = new Map(logRows.map((r) => [r.booking_id, r]));

  const items: LiveAttendanceListItem[] = bookings.map((b) => {
    const log = logMap.get(b.id);
    return {
      bookingId: b.id,
      bookingDate: b.bookingDate,
      startHour: b.startHour,
      endHour: b.endHour,
      roomName: b.roomName ? normalizeRoomName(b.roomName) : '未知直播间',
      streamerNickname: b.streamerNickname,
      streamerSphId: b.streamerSphId ?? '',
      operatorName: b.operatorName ?? '',
      bookingType: b.bookingType ?? 'streamer',
      verdict: normalizeVerdict(log?.verdict),
      reason: log?.reason ?? null,
      waived: log?.waived_at != null,
    };
  });

  return { date: targetDate, items };
}

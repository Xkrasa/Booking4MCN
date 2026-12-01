import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { debugBooking, liveBooking, makeupBooking } from '@server/database/schema';
import {
  ACTIVE_DEBUG_BOOKING_STATUSES,
  ACTIVE_LIVE_BOOKING_STATUSES,
  ACTIVE_MAKEUP_BOOKING_STATUSES,
} from '@shared/booking-status';
import { shiftDateStr } from '@shared/booking-window';
import { bookingIntervalOnDate } from '@shared/booking-grid';
import { DEBUG_SLOT_MINUTES } from '@shared/debug-booking';
import { MAKEUP_SLOT_MINUTES } from '@shared/makeup-booking';
import {
  clipMaintenanceBlockToDate,
  resolveMakeupArtistNameBySlotId,
  type MaintenanceRoomType,
} from '@shared/room-maintenance';
import { minutesOverlap } from '@shared/time-interval';

function enumerateDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  let cursor = startDate;
  // 安全上限 366 天，防止异常超长跨度导致内存膨胀
  for (let i = 0; i < 366 && cursor <= endDate; i++) {
    dates.push(cursor);
    cursor = shiftDateStr(cursor, 1);
  }
  return dates;
}

function artistNamesForSlotId(roomId: string): string[] {
  const resolved = resolveMakeupArtistNameBySlotId(roomId);
  return resolved && resolved !== roomId ? [resolved, roomId] : [roomId];
}

/**
 * 批量关闭单日多个对象 × 时段前的在册预约冲突校验（覆盖 live / makeup / artist 三域）。
 */
export async function assertNoBookingConflictForBatch(
  db: PostgresJsDatabase,
  roomType: 'live' | 'makeup' | 'artist',
  date: string,
  items: Array<{ roomId: string; startMinute: number; endMinute: number }>,
): Promise<void> {
  const roomIds = [...new Set(items.map((i) => i.roomId))];
  if (roomIds.length === 0) return;

  if (roomType === 'live') {
    const prevDate = shiftDateStr(date, -1);
    const bookings = await db
      .select({
        roomId: liveBooking.roomId,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
      })
      .from(liveBooking)
      .where(
        and(
          inArray(liveBooking.roomId, roomIds),
          inArray(liveBooking.bookingDate, [prevDate, date]),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      );

    for (const item of items) {
      const hit = bookings.find((b) => {
        if (b.roomId !== item.roomId) return false;
        const occ = bookingIntervalOnDate(b, date);
        if (!occ) return false;
        return minutesOverlap(occ.startHour * 60, occ.endHour * 60, item.startMinute, item.endMinute);
      });
      if (hit) {
        throw new BadRequestException(
          `所选时段已有主播「${hit.streamerNickname}」的预约，请先在排班总览处理后再关闭`,
        );
      }
    }
    return;
  }

  if (roomType === 'artist') {
    const candidateNames = [
      ...new Set(roomIds.flatMap((id) => artistNamesForSlotId(id))),
    ];
    const bookings = await db
      .select({
        artistName: makeupBooking.artistName,
        slotIndex: makeupBooking.slotIndex,
        associatedNickname: makeupBooking.associatedNickname,
      })
      .from(makeupBooking)
      .where(
        and(
          inArray(makeupBooking.artistName, candidateNames),
          eq(makeupBooking.bookingDate, date),
          inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
        ),
      );

    for (const item of items) {
      const names = new Set(artistNamesForSlotId(item.roomId));
      const hit = bookings.find((b) => {
        if (!names.has(b.artistName)) return false;
        const range = MAKEUP_SLOT_MINUTES[b.slotIndex];
        if (!range) return false;
        return minutesOverlap(range.start, range.end, item.startMinute, item.endMinute);
      });
      if (hit) {
        throw new BadRequestException(
          `${hit.artistName} 所选档位已有预约${hit.associatedNickname ? `（${hit.associatedNickname}）` : ''}，请先处理预约后再暂停`,
        );
      }
    }
    return;
  }

  const bookings = await db
    .select({
      roomId: makeupBooking.roomId,
      slotIndex: makeupBooking.slotIndex,
      associatedNickname: makeupBooking.associatedNickname,
    })
    .from(makeupBooking)
    .where(
      and(
        inArray(makeupBooking.roomId, roomIds),
        eq(makeupBooking.bookingDate, date),
        inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
      ),
    );

  for (const item of items) {
    const hit = bookings.find((b) => {
      if (b.roomId !== item.roomId) return false;
      const range = MAKEUP_SLOT_MINUTES[b.slotIndex];
      if (!range) return false;
      return minutesOverlap(range.start, range.end, item.startMinute, item.endMinute);
    });
    if (hit) {
      throw new BadRequestException(
        `所选档位已有预约${hit.associatedNickname ? `（${hit.associatedNickname}）` : ''}，请先处理预约后再关闭`,
      );
    }
  }
}

/**
 * 新增跨日/整日维保或调休规则前的在册预约冲突校验（覆盖 live / makeup / artist / debug 四域）。
 */
export async function assertNoBookingConflictForRange(
  db: PostgresJsDatabase,
  input: {
    roomType: MaintenanceRoomType;
    roomId: string;
    startDate: string;
    endDate: string;
    startMinute: number;
    endMinute: number;
  },
): Promise<void> {
  const { roomType, roomId, startDate, endDate, startMinute, endMinute } = input;
  const block = { startDate, endDate, startMinute, endMinute };
  const dates = enumerateDates(startDate, endDate);

  if (roomType === 'live') {
    const prevDate = shiftDateStr(startDate, -1);
    const bookings = await db
      .select({
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
      })
      .from(liveBooking)
      .where(
        and(
          eq(liveBooking.roomId, roomId),
          gte(liveBooking.bookingDate, prevDate),
          lte(liveBooking.bookingDate, endDate),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      );

    for (const d of dates) {
      const clipped = clipMaintenanceBlockToDate(block, d);
      if (!clipped) continue;
      const hit = bookings.find((b) => {
        const occ = bookingIntervalOnDate(b, d);
        if (!occ) return false;
        return minutesOverlap(
          occ.startHour * 60,
          occ.endHour * 60,
          clipped.startMinute,
          clipped.endMinute,
        );
      });
      if (hit) {
        throw new BadRequestException(
          `${d} 该直播间时段已有主播「${hit.streamerNickname}」的预约，请先处理预约后再设置关闭`,
        );
      }
    }
    return;
  }

  if (roomType === 'makeup') {
    const bookings = await db
      .select({
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        associatedNickname: makeupBooking.associatedNickname,
      })
      .from(makeupBooking)
      .where(
        and(
          eq(makeupBooking.roomId, roomId),
          gte(makeupBooking.bookingDate, startDate),
          lte(makeupBooking.bookingDate, endDate),
          inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
        ),
      );

    for (const b of bookings) {
      const clipped = clipMaintenanceBlockToDate(block, b.bookingDate);
      const range = MAKEUP_SLOT_MINUTES[b.slotIndex];
      if (clipped && range && minutesOverlap(range.start, range.end, clipped.startMinute, clipped.endMinute)) {
        throw new BadRequestException(
          `${b.bookingDate} 第${b.slotIndex}档已有预约${b.associatedNickname ? `（${b.associatedNickname}）` : ''}，请先处理预约后再设置关闭`,
        );
      }
    }
    return;
  }

  if (roomType === 'artist') {
    const names = artistNamesForSlotId(roomId);
    const bookings = await db
      .select({
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        artistName: makeupBooking.artistName,
        associatedNickname: makeupBooking.associatedNickname,
      })
      .from(makeupBooking)
      .where(
        and(
          inArray(makeupBooking.artistName, names),
          gte(makeupBooking.bookingDate, startDate),
          lte(makeupBooking.bookingDate, endDate),
          inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
        ),
      );

    for (const b of bookings) {
      const clipped = clipMaintenanceBlockToDate(block, b.bookingDate);
      const range = MAKEUP_SLOT_MINUTES[b.slotIndex];
      if (clipped && range && minutesOverlap(range.start, range.end, clipped.startMinute, clipped.endMinute)) {
        throw new BadRequestException(
          `${b.bookingDate} ${b.artistName} 第${b.slotIndex}档已有预约${b.associatedNickname ? `（${b.associatedNickname}）` : ''}，请先处理预约后再设置调休`,
        );
      }
    }
    return;
  }

  // debug 调试师
  const bookings = await db
    .select({
      bookingDate: debugBooking.bookingDate,
      slotIndex: debugBooking.slotIndex,
      streamerNickname: debugBooking.streamerNickname,
    })
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.technicianId, roomId),
        gte(debugBooking.bookingDate, startDate),
        lte(debugBooking.bookingDate, endDate),
        inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
      ),
    );

  for (const b of bookings) {
    const clipped = clipMaintenanceBlockToDate(block, b.bookingDate);
    const range = DEBUG_SLOT_MINUTES[b.slotIndex];
    if (clipped && range && minutesOverlap(range.start, range.end, clipped.startMinute, clipped.endMinute)) {
      throw new BadRequestException(
        `${b.bookingDate} 第${b.slotIndex}档已有调试预约（${b.streamerNickname}），请先在档期板取消预约后再设置调休`,
      );
    }
  }
}

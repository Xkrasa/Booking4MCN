import { isBookingOccupyingHour } from '@shared/time-interval';
import type { MaintenanceBlock } from '@shared/room-maintenance';

export type RoomAvailabilityStatus = 'free' | 'partial' | 'busy' | 'maintenance';

export interface RoomAvailabilityItem {
  roomId: string;
  roomName: string;
  floor: string | null;
  tags?: string[];
  status: RoomAvailabilityStatus;
  freeHours: number[];
  conflictHours: number[];
  maintenanceHours: number[];
  summary: string;
}

export interface RoomAvailabilityResponse {
  date: string;
  hours: number[];
  items: RoomAvailabilityItem[];
}

export interface RoomAvailabilityRoomInput {
  id: string;
  name: string;
  floor?: string | null;
  tags?: string[];
}

export interface RoomAvailabilityBookingInput {
  roomId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
}

const STATUS_WEIGHT: Record<RoomAvailabilityStatus, number> = {
  free: 0,
  partial: 1,
  busy: 2,
  maintenance: 3,
};

function hasLiveMaintenanceAtHour(
  blocks: readonly MaintenanceBlock[],
  roomId: string,
  hour: number,
): boolean {
  const slotStart = hour * 60;
  const slotEnd = (hour + 1) * 60;
  return blocks.some(
    (b) =>
      b.roomType === 'live' &&
      b.roomId === roomId &&
      b.startMinute < slotEnd &&
      b.endMinute > slotStart,
  );
}

/**
 * 批量评估房间列表在指定日期 × 小时集合下的可用性：
 * 1. 先查维保/时段关闭（不可约，高分不可置换）；
 * 2. 再用 `isBookingOccupyingHour` 判预约占用（兼容前一日跨午夜延伸段）；
 * 3. 按 free → partial → busy → maintenance 排序，同态维持原始房间顺序。
 */
export function evaluateRoomsAvailability(input: {
  date: string;
  hours: readonly number[];
  rooms: readonly RoomAvailabilityRoomInput[];
  bookings: readonly RoomAvailabilityBookingInput[];
  maintenanceBlocks: readonly MaintenanceBlock[];
}): RoomAvailabilityItem[] {
  const uniqueHours = Array.from(
    new Set(input.hours.filter((h) => Number.isInteger(h) && h >= 0 && h < 24)),
  ).sort((a, b) => a - b);

  if (uniqueHours.length === 0 || input.rooms.length === 0) {
    return [];
  }

  const bookingsByRoom = new Map<string, RoomAvailabilityBookingInput[]>();
  for (const booking of input.bookings) {
    const arr = bookingsByRoom.get(booking.roomId);
    if (arr) arr.push(booking);
    else bookingsByRoom.set(booking.roomId, [booking]);
  }

  const evaluated = input.rooms.map((room, index) => {
    const roomBookings = bookingsByRoom.get(room.id) ?? [];
    const freeHours: number[] = [];
    const conflictHours: number[] = [];
    const maintenanceHours: number[] = [];

    for (const h of uniqueHours) {
      if (hasLiveMaintenanceAtHour(input.maintenanceBlocks, room.id, h)) {
        maintenanceHours.push(h);
        continue;
      }
      const occupied = roomBookings.some((b) =>
        isBookingOccupyingHour(b.bookingDate, b.startHour, b.endHour, input.date, h),
      );
      if (occupied) {
        conflictHours.push(h);
      } else {
        freeHours.push(h);
      }
    }

    let status: RoomAvailabilityStatus;
    let summary: string;

    if (
      maintenanceHours.length === uniqueHours.length ||
      (maintenanceHours.length > 0 && freeHours.length === 0 && conflictHours.length === 0)
    ) {
      status = 'maintenance';
      summary = '维保/关闭不可约';
    } else if (freeHours.length === uniqueHours.length) {
      status = 'free';
      summary = '全部空闲';
    } else if (freeHours.length === 0) {
      status = 'busy';
      summary = '已被预约占用';
    } else {
      status = 'partial';
      summary = `空闲 ${freeHours.length}/${uniqueHours.length} 小时`;
    }

    return {
      index,
      item: {
        roomId: room.id,
        roomName: room.name,
        floor: room.floor ?? null,
        ...(room.tags && room.tags.length > 0 ? { tags: room.tags } : {}),
        status,
        freeHours,
        conflictHours,
        maintenanceHours,
        summary,
      },
    };
  });

  evaluated.sort(
    (a, b) =>
      STATUS_WEIGHT[a.item.status] - STATUS_WEIGHT[b.item.status] || a.index - b.index,
  );

  return evaluated.map((entry) => entry.item);
}

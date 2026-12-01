import {
  groupScheduleForMobile,
  generateDatesFromTemplate,
  hasBookingConflict,
  bookingIntervalOnDate,
  isArtistLockedByMaintenance,
  mergeBookingHours,
} from '@shared/booking-grid';
import dayjs = require('dayjs');

describe('booking grid helpers', () => {
  it('merges adjacent hours and preserves gaps', () => {
    expect(mergeBookingHours([3, 4, 6, 8, 9])).toEqual([
      { startHour: 3, endHour: 5 },
      { startHour: 6, endHour: 7 },
      { startHour: 8, endHour: 10 },
    ]);
    expect(mergeBookingHours([])).toEqual([]);
  });

  it('bookingIntervalOnDate：跨午夜预约的占用段落在正确的日期上', () => {
    // 当日跨午夜：起始日只占 [22, 24)，凌晨段归次日
    expect(
      bookingIntervalOnDate({ bookingDate: '2026-09-11', startHour: 22, endHour: 2 }, '2026-09-11'),
    ).toEqual({ startHour: 22, endHour: 24 });
    // 前一日跨午夜：延伸段压在本日 [0, 2)
    expect(
      bookingIntervalOnDate({ bookingDate: '2026-09-10', startHour: 22, endHour: 2 }, '2026-09-11'),
    ).toEqual({ startHour: 0, endHour: 2 });
    // 前一日非跨午夜 / 次日预约：与本日无关
    expect(
      bookingIntervalOnDate({ bookingDate: '2026-09-10', startHour: 14, endHour: 16 }, '2026-09-11'),
    ).toBeNull();
    expect(
      bookingIntervalOnDate({ bookingDate: '2026-09-12', startHour: 22, endHour: 2 }, '2026-09-11'),
    ).toBeNull();
  });

  it('detects ordinary and cross-midnight booking conflicts（按目标日期判定）', () => {
    const target = '2026-09-11';
    const bookings = [
      { bookingDate: target, startHour: 14, endHour: 16 },
      { bookingDate: target, startHour: 22, endHour: 2 },
      { bookingDate: '2026-09-10', startHour: 22, endHour: 2 },
      { bookingDate: '2026-09-10', startHour: 14, endHour: 16 },
    ];

    // 当日普通时段与当日跨午夜起始段
    expect(hasBookingConflict(target, [{ startHour: 15, endHour: 17 }], bookings)).toBe(true);
    expect(hasBookingConflict(target, [{ startHour: 23, endHour: 24 }], bookings)).toBe(true);
    // 前一日跨午夜预约压在本日清晨
    expect(hasBookingConflict(target, [{ startHour: 0, endHour: 1 }], bookings)).toBe(true);
    expect(hasBookingConflict(target, [{ startHour: 1, endHour: 2 }], bookings)).toBe(true);
    // 空档
    expect(hasBookingConflict(target, [{ startHour: 16, endHour: 18 }], bookings)).toBe(false);
    // 当日跨午夜预约的凌晨段属次日：本日 1 点不与它冲突（旧实现的误判方向）
    expect(
      hasBookingConflict(target, [{ startHour: 1, endHour: 2 }], [
        { bookingDate: target, startHour: 22, endHour: 2 },
      ]),
    ).toBe(false);
    // 前一日非跨午夜预约不压本日（旧实现看不到前一日，新实现不误伤）
    expect(
      hasBookingConflict(target, [{ startHour: 15, endHour: 17 }], [
        { bookingDate: '2026-09-10', startHour: 14, endHour: 16 },
      ]),
    ).toBe(false);
  });

  it('locks artists by normalized maintenance target', () => {
    const blocks = [{
      id: 'm1',
      roomType: 'artist',
      roomId: 'artist_a',
      roomName: '妆造师A',
      startMinute: 900,
      endMinute: 990,
      maintenanceType: 'reserved',
      reason: '占用',
      contactPerson: null,
    }] as any;

    expect(isArtistLockedByMaintenance(blocks, '妆造师A', 930, 960)).toBe(true);
    expect(isArtistLockedByMaintenance(blocks, '妆造师B', 930, 960)).toBe(false);
  });

  it('generates unique future dates from week templates', () => {
    const today = new Date('2026-08-25T00:00:00');
    const dates = generateDatesFromTemplate(
      ['2026-08-24', '2026-08-31'],
      [0, 1],
      dayjs(today),
    );

    expect(dates).toEqual(['2026-08-25', '2026-08-31', '2026-09-01']);
  });

  it('groups selected-room schedule by date for mobile reading', () => {
    const weekDays = ['2026-08-24', '2026-08-25'];
    const dailySchedule = {
      '2026-08-24': {
        rooms: [{ id: 'room-a', name: '直播间A' }],
        timeSlots: [
          {
            label: '09:00',
            bookings: [
              { roomId: 'room-a', bookingId: 'b1', streamerNickname: '主播一' },
              { roomId: 'room-b', bookingId: 'other-room', streamerNickname: '其他房间' },
            ],
          },
          { label: '10:00', bookings: [] },
        ],
      },
      '2026-08-25': {
        rooms: [{ id: 'room-a', name: '直播间A' }],
        timeSlots: [],
      },
    } as any;

    const groups = groupScheduleForMobile(weekDays, dailySchedule, 'room-a');

    expect(groups).toHaveLength(2);
    expect(groups[0].weekday).toBe('周一');
    expect(groups[0].items).toHaveLength(1);
    expect(groups[0].items[0]).toMatchObject({
      date: '2026-08-24',
      label: '09:00',
      cell: { bookingId: 'b1' },
    });
    expect(groups[1].items).toHaveLength(0);
  });
});

import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { liveBooking, liveRoom } from '@server/database/schema';

const WEEK_START = '2026-10-26';
const WEEK_DATES = [
  '2026-10-26',
  '2026-10-27',
  '2026-10-28',
  '2026-10-29',
  '2026-10-30',
  '2026-10-31',
  '2026-11-01',
];

type Row = Record<string, unknown>;

function chainBuilder(rows: Row[]) {
  const builder: Record<string, jest.Mock> = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn(async () => rows),
  };
  builder.then = ((onFulfilled: (rows: Row[]) => unknown) =>
    Promise.resolve(rows).then(onFulfilled)) as never;
  return builder;
}

describe('AdminScheduleService — 周范围端点（1 请求替代逐日扇出）', () => {
  let service: AdminScheduleService;
  let mockDb: Record<string, jest.Mock>;
  let externalStreamer: Record<string, jest.Mock>;
  const roomsRows: Row[] = [{ id: 'room-1', name: '直播间A' }];
  const bookingsRows: Row[] = [
    {
      id: 'b1',
      roomId: 'room-1',
      bookingDate: '2026-10-26',
      startHour: 10,
      endHour: 12,
      streamerNickname: '主播甲',
      streamerSphId: 'sph-1',
      operatorName: '运营甲',
      status: 'confirmed',
      bookingType: 'streamer',
      bookedBy: 'user-1',
      compositeScore: '90',
      monthlyRevenue: '100000',
    },
  ];

  beforeEach(() => {
    const tableBuilders = new Map<unknown, Record<string, jest.Mock>>([
      [liveRoom, chainBuilder(roomsRows)],
      [liveBooking, chainBuilder(bookingsRows)],
    ]);
    mockDb = {
      select: jest.fn().mockReturnValue({
        from: (table: unknown) =>
          tableBuilders.get(table) ?? chainBuilder([]),
      }),
      execute: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(mockDb)),
    };

    externalStreamer = {
      findBySphId: jest.fn(),
      getRevenueDurationRangeMap: jest
        .fn()
        .mockResolvedValue({
          map: new Map([['sph-1|2026-10-26', { revenue: 1234, duration: 5.5 }]]),
          degraded: false,
        }),
      getDailyRevenueMap: jest.fn().mockResolvedValue(new Map()),
      getLiveDurationMap: jest.fn().mockResolvedValue(new Map()),
      getOperatorGroupMap: jest.fn().mockResolvedValue(new Map()),
    };

    service = new AdminScheduleService(
      mockDb as never,
      externalStreamer as never,
      { enqueue: jest.fn() } as never,
      {} as never,
      new RoomMaintenanceService(mockDb as never),
    );
  });

  it('周查询只发起 1 次数仓范围聚合，不再逐日调用单日流水/时长接口', async () => {
    const result = await service.getWeeklySchedule(WEEK_START, 'streamer', [
      'room-1',
    ]);

    expect(
      externalStreamer.getRevenueDurationRangeMap,
    ).toHaveBeenCalledTimes(1);
    expect(externalStreamer.getRevenueDurationRangeMap).toHaveBeenCalledWith(
      ['sph-1'],
      WEEK_DATES,
    );
    expect(externalStreamer.getDailyRevenueMap).not.toHaveBeenCalled();
    expect(externalStreamer.getLiveDurationMap).not.toHaveBeenCalled();
    expect(result.dates).toEqual(WEEK_DATES);
    expect(Object.keys(result.dailySchedule).sort()).toEqual(
      [...WEEK_DATES].sort(),
    );
    expect(Object.keys(result.maintenanceByDate).sort()).toEqual(
      [...WEEK_DATES].sort(),
    );
    expect(result.degraded).toEqual({ metrics: false, maintenance: false });
  });

  it('格子按 (房间, 日期) 组装：指标取自范围聚合结果，单日语义不变', async () => {
    const result = await service.getWeeklySchedule(WEEK_START, 'streamer', [
      'room-1',
    ]);

    const monday = result.dailySchedule['2026-10-26'];
    const cell = monday.timeSlots
      .find((s) => s.label === '10:00')
      ?.bookings.find((b) => b.roomId === 'room-1');
    expect(cell?.bookingId).toBe('b1');
    expect(cell?.actualRevenue).toBe(1234);
    expect(cell?.actualDuration).toBe(5.5);
    expect(cell?.streamerStatus).toBe('normal');
  });

  it('单日 getSchedule 路径同样复用范围实现（行为不变）', async () => {
    const schedule = await service.getSchedule('2026-10-26', 'streamer', [
      'room-1',
    ]);

    expect(
      externalStreamer.getRevenueDurationRangeMap,
    ).toHaveBeenCalledTimes(1);
    expect(schedule.rooms).toEqual([{ id: 'room-1', name: '直播间A' }]);
    expect(schedule.timeSlots).toHaveLength(24);
  });
});

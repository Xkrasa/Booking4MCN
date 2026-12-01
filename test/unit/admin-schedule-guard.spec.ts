import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { ConflictException } from '@nestjs/common';

import { fake } from '../helpers/test-doubles';
describe('AdminScheduleService — 全员可见口径与维保冲突拦截', () => {
  let service: AdminScheduleService;
  let mockDb: {
    select: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    orderBy: jest.Mock;
    limit: jest.Mock;
    offset: jest.Mock;
    leftJoin: jest.Mock;
    execute: jest.Mock;
    transaction: jest.Mock;
  };

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      offset: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(async (cb) => cb({
        execute: jest.fn().mockResolvedValue([]),
        select: jest.fn().mockReturnThis(),
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        for: jest.fn().mockResolvedValue([]),
        insert: jest.fn().mockReturnThis(),
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ id: 'booking-new' }]),
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
      })),
    };

    const externalStreamer = {
      findBySphId: jest.fn(),
      getRevenueDurationRangeMap: jest
        .fn()
        .mockResolvedValue({ map: new Map(), degraded: false }),
      getDailyRevenueMap: jest.fn().mockResolvedValue(new Map()),
      getLiveDurationMap: jest.fn().mockResolvedValue(new Map()),
      getOperatorGroupMap: jest.fn().mockResolvedValue(new Map()),
    };
    const outboxService = { enqueue: jest.fn() };

    service = new AdminScheduleService(
      fake(mockDb),
      fake(externalStreamer),
      fake(outboxService),
      fake({}),
      new RoomMaintenanceService(fake(mockDb)),
    );
  });

  it('普通运营查看排班时，非本人预约全员可见（2026-09-01 口径：主播/评分/流水不脱敏）', async () => {
    const rawRooms = [{ id: 'room-1', name: '直播间A' }];
    const rawBookings = [
      {
        id: 'b-other',
        roomId: 'room-1',
        bookingDate: '2026-08-28',
        startHour: 10,
        endHour: 14,
        streamerNickname: '头部大主播',
        streamerSphId: 'sph-top',
        operatorName: '李四运营',
        status: 'confirmed',
        bookingType: 'streamer',
        bookedBy: 'user-other',
        compositeScore: '98',
        monthlyRevenue: '500000',
      },
    ];

    const roomsBuilder = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockResolvedValue(rawRooms),
    };

    const bookingsBuilder = {
      from: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue(rawBookings),
    };

    mockDb.select.mockReturnValueOnce(roomsBuilder).mockReturnValueOnce(bookingsBuilder);

    const res = await service.getSchedule('2026-08-28', 'streamer', ['room-1']);

    const slot10 = res.timeSlots.find((s) => s.label === '10:00');
    expect(slot10).toBeDefined();
    const cell = slot10?.bookings.find((b) => b.roomId === 'room-1');
    expect(cell?.streamerNickname).toBe('头部大主播'); // 排班总览放开全员可见
    expect(cell?.operatorName).toBe('李四运营');
    expect(cell?.compositeScore).toBe(98);
    expect(cell?.monthlyRevenue).toBe(500000);
  });

  it('管理员可查看全量未脱敏主播与业务数据', async () => {
    const rawRooms = [{ id: 'room-1', name: '直播间A' }];
    const rawBookings = [
      {
        id: 'b-other',
        roomId: 'room-1',
        bookingDate: '2026-08-28',
        startHour: 10,
        endHour: 14,
        streamerNickname: '头部大主播',
        streamerSphId: 'sph-top',
        operatorName: '李四运营',
        status: 'confirmed',
        bookingType: 'streamer',
        bookedBy: 'user-other',
        compositeScore: '98',
        monthlyRevenue: '500000',
      },
    ];

    const roomsBuilder = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockResolvedValue(rawRooms),
    };

    const bookingsBuilder = {
      from: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue(rawBookings),
    };

    mockDb.select.mockReturnValueOnce(roomsBuilder).mockReturnValueOnce(bookingsBuilder);

    const res = await service.getSchedule('2026-08-28', 'streamer', ['room-1']);

    const slot10 = res.timeSlots.find((s) => s.label === '10:00');
    const cell = slot10?.bookings.find((b) => b.roomId === 'room-1');
    expect(cell?.streamerNickname).toBe('头部大主播');
    expect(cell?.operatorName).toBe('李四运营');
    expect(cell?.compositeScore).toBe(98);
    expect(cell?.monthlyRevenue).toBe(500000);
  });

  it('全员可见口径：无角色信息（如未登记名册的登录人）同样拿到完整数据', async () => {
    const rawRooms = [{ id: 'room-1', name: '直播间A' }];
    const rawBookings = [
      {
        id: 'b-other',
        roomId: 'room-1',
        bookingDate: '2026-08-28',
        startHour: 10,
        endHour: 14,
        streamerNickname: '大主播B',
        streamerSphId: 'sph-b',
        operatorName: '李四运营',
        status: 'confirmed',
        bookingType: 'streamer',
        bookedBy: 'user-other',
        compositeScore: '92',
        monthlyRevenue: '300000',
      },
    ];

    const roomsBuilder = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockResolvedValue(rawRooms),
    };

    const bookingsBuilder = {
      from: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue(rawBookings),
    };

    mockDb.select.mockReturnValueOnce(roomsBuilder).mockReturnValueOnce(bookingsBuilder);

    // 全员可见口径不依赖请求者身份；此处不传 requester（getSchedule 本无该参数）
    const res = await service.getSchedule('2026-08-28', 'streamer', ['room-1']);

    const slot10 = res.timeSlots.find((s) => s.label === '10:00');
    const cell = slot10?.bookings.find((b) => b.roomId === 'room-1');
    expect(cell?.streamerNickname).toBe('大主播B');
    expect(cell?.operatorName).toBe('李四运营');
    expect(cell?.compositeScore).toBe(92);
  });

  it('强制创建排班时，若目标时段处于 active 维保中，抛出 ConflictException', async () => {
    mockDb.limit.mockResolvedValueOnce([{ id: 'room-1', name: '直播间A' }]);
    mockDb.transaction = jest.fn(async (cb) => {
      const tx = {
        // claim 会先在锁内复查占用（select/from/where/for），因此替身必须支持该链；
        // 占用复查返回空集，好让流程走到维保校验那一步。
        select: jest.fn().mockReturnThis(),
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        for: jest.fn().mockResolvedValue([]),
        execute: jest.fn().mockImplementation(async (q: any) => {
          if (q && q.queryChunks && JSON.stringify(q.queryChunks).includes('room_maintenance')) {
            return [{
              id: 'm-1',
              room_type: 'live',
              room_id: 'room-1',
              room_name: '直播间A',
              start_date: '2026-08-28',
              end_date: '2026-08-28',
              start_minute: 600,
              end_minute: 840,
              maintenance_type: 'repair',
              reason: '灯光改造',
              contact_person: null,
              status: 'active',
              created_by: null,
              created_at: new Date(),
            }];
          }
          return [];
        }),
      };
      return cb(tx);
    });

    await expect(
      service.forceCreateBooking(
        {
          roomId: 'room-1',
          bookingDate: '2026-08-28',
          startHour: 10,
          endHour: 14,
          streamerNickname: '主播A',
        },
        'admin-id',
        '管理员乙',
      ),
    ).rejects.toThrow(ConflictException);
  });
});

import { BadRequestException } from '@nestjs/common';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';

import { fake } from '../helpers/test-doubles';
/**
 * 创建侧「时段已开始」守卫的服务端入口测试（2026-09-11 补齐）。
 * 时间冻结在北京时间 2026-09-11（周五）15:00：当日 10 点已过、16 点未开始、
 * 妆造第 2 档（12:45 开始）已过、第 4 档（16:15 开始）未开始。
 */

const FROZEN = new Date('2026-09-11T15:00:00+08:00');

interface ChainMock {
  select: jest.Mock;
  from: jest.Mock;
  leftJoin: jest.Mock;
  where: jest.Mock;
  limit: jest.Mock;
  orderBy: jest.Mock;
  then: (
    resolve: (v: unknown[]) => void,
    reject: (e: unknown) => void,
  ) => Promise<void>;
}

const makeChainDb = (): ChainMock => ({
  select: jest.fn().mockReturnThis(),
  from: jest.fn().mockReturnThis(),
  leftJoin: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  // limit 恒返一间在用直播间：房间有效性守卫（票 09）在本 spec 全部用例里都是
  // 唯一真正走 .limit 的查询（batch 路径会查两次：批量守卫 + 循环内 createBooking 各一次；
  // 其余用例都在槽位检查处提前抛出，走不到封禁/评分查询）
  limit: jest.fn().mockResolvedValue([{ name: '直播间B', active: true }]),
  orderBy: jest.fn().mockReturnThis(),
  // 可预约范围守卫接线后，房间行之后还会直查绑定组（where 后直接 await、无 limit）：
  // 链对象自身 thenable，恒返空集 = 房间未绑定组 = 不限制，本卷用例不触达范围判定
  then: (
    resolve: (v: unknown[]) => void,
    reject: (e: unknown) => void,
  ) => Promise.resolve([]).then(resolve, reject),
});

describe('服务端创建守卫：已开始时段不可预约（三个入口）', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  describe('LiveBookingService.createBooking（直播单约）', () => {
    let service: LiveBookingService;
    beforeEach(() => {
      service = new LiveBookingService(
        fake(makeChainDb()),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
      );
    });

    it('当天已过小时（10:00，now=15:00）→ 400「时段已过」', async () => {
      const promise = service.createBooking(
        {
          roomId: 'r-1',
          bookingDate: '2026-09-11',
          startHour: 10,
          endHour: 12,
          streamerNickname: '测试主播',
          streamerSphId: 'sph-test',
          operatorName: '运营甲',
          bookingType: 'streamer',
        },
        'u-1',
        '运营甲',
      );
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow('时段 10:00 已过，不可预约');
    });
  });

  describe('LiveBookingService.createCombinedBooking（联动预约）', () => {
    let service: LiveBookingService;
    beforeEach(() => {
      service = new LiveBookingService(
        fake(makeChainDb()),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
      );
    });

    it('直播时段已过 → 400，文案与单独预约一致', async () => {
      const promise = service.createCombinedBooking(
        {
          roomId: 'r-1',
          bookingDate: '2026-09-11',
          startHour: 10,
          endHour: 12,
          streamerNickname: '测试主播',
          streamerSphId: 'sph-test',
          operatorName: '运营甲',
          bookingType: 'streamer',
          needMakeup: false,
        },
        'u-1',
        '运营甲',
      );
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow('时段 10:00 已过，不可预约');
    });

    it('直播时段未过但妆造档位已过（第 2 档 12:45 开始）→ 400「该档位时段已过」', async () => {
      const promise = service.createCombinedBooking(
        {
          roomId: 'r-1',
          bookingDate: '2026-09-11',
          startHour: 16,
          endHour: 18,
          streamerNickname: '测试主播',
          streamerSphId: 'sph-test',
          operatorName: '运营甲',
          bookingType: 'streamer',
          needMakeup: true,
          makeupConfig: { makeupRoomId: 'm-1', slotIndex: 2, artistName: '许诺' },
        },
        'u-1',
        '运营甲',
      );
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow('该档位时段已过，不可预约');
    });
  });

  describe('LiveBookingService.createBatchBookings（批量提交）', () => {
    let service: LiveBookingService;
    beforeEach(() => {
      service = new LiveBookingService(
        fake(makeChainDb()),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
      );
    });

    it('含已过时段的日期不中断批量，记入 skippedDates 并带守卫原因', async () => {
      const res = await service.createBatchBookings(
        {
          roomId: 'r-1',
          bookingDates: ['2026-09-11'],
          startHour: 10,
          endHour: 12,
          timeSlots: [{ startHour: 10, endHour: 12 }],
          streamerNickname: '测试主播',
          streamerSphId: 'sph-test',
          operatorName: '运营甲',
          bookingType: 'streamer',
        },
        'u-1',
        '运营甲',
      );
      expect(res.results).toEqual([]);
      expect(res.skippedDates).toEqual([
        {
          bookingDate: '2026-09-11 10:00-12:00',
          reason: '时段 10:00 已过，不可预约',
        },
      ]);
    });
  });

  describe('MakeupBookingService.createBooking（妆造单约）', () => {
    let service: MakeupBookingService;
    beforeEach(() => {
      service = new MakeupBookingService(
        fake(makeChainDb()),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
      );
    });

    it('已过档位（第 2 档 12:45 开始，now=15:00）→ 400「该档位时段已过」', async () => {
      const promise = service.createBooking(
        {
          roomId: 'm-1',
          bookingDate: '2026-09-11',
          slotIndex: 2,
          artistName: '许诺',
          associatedNickname: '测试主播',
          operatorName: '运营甲',
          bookingType: 'streamer',
        },
        'u-1',
        '运营甲',
      );
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow('该档位时段已过，不可预约');
    });
  });
});

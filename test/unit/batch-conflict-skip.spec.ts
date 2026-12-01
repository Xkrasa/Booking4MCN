import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';

import { fake } from '../helpers/test-doubles';
/**
 * 批量预约的冲突跳过行为（验收票 20-4 残值）：
 * createBatchBookings 对冲突日期**不中断**批量——ConflictException 被翻译成
 * skippedDates 里的统一原因（「冲突或评分不足」），其余日期照常提交。
 * 此前该路径只有「已过时段守卫」分支有直测（past-slot-guard-server.spec.ts）。
 *
 * 断言边界：只测「冲突 → 跳过 + 原因归一」这一条；评分置换/排队上限不在本卷。
 */

const FROZEN = new Date('2026-09-11T15:00:00+08:00');

// 20:00-22:00 的在册占用（status confirmed、同日、绝对区间相交 → occupants 的
// JS 侧过滤会放行它），使 createBooking 预检命中冲突
const conflictRow = {
  id: 'b-x',
  bookingDate: '2026-09-11',
  startHour: 20,
  endHour: 22,
  status: 'confirmed',
  streamerNickname: '占位主播',
  streamerSphId: 'sph-x',
  operatorName: '运营乙',
  bookedBy: 'u-2',
  createdAt: new Date(),
};

const makeConflictDb = () => {
  let selected: Record<string, unknown> | undefined;
  const db = {
    select: jest.fn().mockImplementation((fields?: Record<string, unknown>) => {
      selected = fields;
      return db;
    }),
    from: jest.fn().mockReturnThis(),
    // where 既要可链（房间守卫走 .limit）又可直接 await（绑定组查询与 occupants
    // 预检都无 limit）：按 select 字段分流——建单范围守卫的绑定组查询（select 含 groupName）
    // 恒返空集 = 房间未绑定 = 不限制；其余 await 得到冲突行；.limit 得到在用房间行
    where: jest.fn().mockImplementation(() => ({
      limit: jest.fn().mockResolvedValue([{ name: '直播间B', active: true }]),
      then: (
        resolve: (v: unknown) => unknown,
        reject: (e: unknown) => unknown,
      ) =>
        Promise.resolve(selected && 'groupName' in selected ? [] : [conflictRow]).then(
          resolve,
          reject,
        ),
    })),
    // assertNotLiveBanned 的考勤/豁免查询走 execute，空集 = 无封禁
    execute: jest.fn().mockResolvedValue([]),
  };
  return db;
};

describe('createBatchBookings — 冲突日期跳过（票 20-4）', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('冲突日期不中断批量，记入 skippedDates 且原因归一', async () => {
    const service = new LiveBookingService(
      fake(makeConflictDb()),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
    );

    const res = await service.createBatchBookings(
      {
        roomId: 'r-1',
        bookingDates: ['2026-09-11'],
        startHour: 20,
        endHour: 22,
        timeSlots: [{ startHour: 20, endHour: 22 }],
        streamerNickname: '测试主播',
        streamerSphId: 'sph-test',
        operatorName: '运营甲',
        bookingType: 'trial',
      },
      'u-1',
      '运营甲',
    );

    expect(res.results).toEqual([]);
    expect(res.skipped).toBe(1);
    expect(res.skippedDates).toEqual([
      { bookingDate: '2026-09-11 20:00-22:00', reason: '该时段已被预约（冲突或评分不足）' },
    ]);
  });
});

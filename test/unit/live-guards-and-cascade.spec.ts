import { BadRequestException } from '@nestjs/common';
import { assertNotMakeupBanned } from '@server/common/makeup-ban-guard';
import {
  assertLiveHoursNotEqual,
  assertLiveSlotBookable,
  assertValidLiveDate,
  assertValidLiveHourRange,
} from '@server/common/live-slot-validation';
import { safeNotifyInvalidatedDebugBookings } from '@server/common/live-invalidation-cascade';
import { notifyInvalidatedDebugBookings } from '@server/common/debug-booking-invalidation';
import { fake } from '../helpers/test-doubles';

jest.mock('@server/common/debug-booking-invalidation', () => ({
  notifyInvalidatedDebugBookings: jest.fn(),
}));

const notifyMock = notifyInvalidatedDebugBookings as jest.MockedFunction<
  typeof notifyInvalidatedDebugBookings
>;

describe('assertNotMakeupBanned — 妆造封禁守卫单源', () => {
  it('占位 SphID（TRIAL / NEW_STREAMER / SPH_ADMIN）且无昵称时直接放行，不查库', async () => {
    const execute = jest.fn();
    const evaluateMakeupBan = jest.fn();

    await assertNotMakeupBanned({ db: { execute }, makeupAttendanceService: { evaluateMakeupBan } }, 'TRIAL', '   ');
    await assertNotMakeupBanned({ db: { execute }, makeupAttendanceService: { evaluateMakeupBan } }, 'SPH_ADMIN', '');

    expect(execute).not.toHaveBeenCalled();
    expect(evaluateMakeupBan).not.toHaveBeenCalled();
  });

  it('命中封禁但经 evaluateMakeupBan 自愈清除后放行', async () => {
    const execute = jest
      .fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce([]);
    const evaluateMakeupBan = jest.fn().mockResolvedValue(undefined);

    await expect(
      assertNotMakeupBanned(
        { db: { execute }, makeupAttendanceService: { evaluateMakeupBan } },
        'SPH-1',
        '小鱼',
      ),
    ).resolves.toBeUndefined();

    expect(evaluateMakeupBan).toHaveBeenCalledWith('小鱼', 'SPH-1');
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('自愈复查仍命中封禁 → 抛 BadRequestException', async () => {
    const execute = jest
      .fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce([{ '?column?': 1 }]);
    const evaluateMakeupBan = jest.fn().mockResolvedValue(undefined);

    await expect(
      assertNotMakeupBanned(
        { db: { execute }, makeupAttendanceService: { evaluateMakeupBan } },
        'SPH-1',
        '小鱼',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('底层数据库异常时降级跳过并记录 debug 日志，不阻塞主流程', async () => {
    const execute = jest.fn().mockRejectedValue(new Error('relation missing'));
    const logger = { error: jest.fn(), debug: jest.fn() };

    await expect(
      assertNotMakeupBanned(
        {
          db: { execute },
          makeupAttendanceService: { evaluateMakeupBan: jest.fn() },
          logger,
        },
        'SPH-1',
        '小鱼',
      ),
    ).resolves.toBeUndefined();
    expect(logger.debug).toHaveBeenCalledTimes(1);
  });
});

describe('live-slot-validation — 直播时段纯校验', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // 2026-09-10 周四 15:00 北京时间
    jest.setSystemTime(new Date('2026-09-10T15:00:00+08:00'));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('合法整点与跨午夜区间放行并返回正确时长', () => {
    expect(() => assertValidLiveHourRange(0, 24)).not.toThrow();
    expect(assertLiveHoursNotEqual(16, 20)).toBe(4);
    expect(assertLiveHoursNotEqual(22, 2)).toBe(4);
    expect(assertLiveSlotBookable({ bookingDate: '2026-09-10', startHour: 16, endHour: 20 })).toBe(4);
  });

  it.each([
    [-1, 10],
    [24, 24],
    [1.5, 10],
    [10, 25],
  ])('非法整点范围抛 400：[%d, %d]', (s, e) => {
    expect(() => assertValidLiveHourRange(s, e)).toThrow(BadRequestException);
  });

  it('非法日期与起止小时相同抛 400', () => {
    expect(() => assertValidLiveDate('2026-02-30')).toThrow(BadRequestException);
    expect(() => assertLiveHoursNotEqual(14, 14)).toThrow('起止小时不能相同');
  });

  it('超长上限校验生效', () => {
    expect(() =>
      assertLiveHoursNotEqual(10, 17, {
        maxDurationHours: 6,
        maxDurationMessage: '超长时段（>6小时）需管理员审批，请单独预约直播间',
      }),
    ).toThrow('超长时段（>6小时）');
  });

  it('requireWindowAndNotStarted=true 时拦截超窗与已过时段；为 false 时豁免', () => {
    expect(() =>
      assertLiveSlotBookable(
        { bookingDate: '2026-10-20', startHour: 16, endHour: 18 },
        { requireWindowAndNotStarted: true },
      ),
    ).toThrow('不在可预约范围内');

    expect(() =>
      assertLiveSlotBookable(
        { bookingDate: '2026-09-10', startHour: 14, endHour: 16 },
        { requireWindowAndNotStarted: true },
      ),
    ).toThrow('时段 14:00 已过');

    expect(
      assertLiveSlotBookable(
        { bookingDate: '2026-10-20', startHour: 10, endHour: 12 },
        { requireWindowAndNotStarted: false },
      ),
    ).toBe(2);
  });
});

describe('safeNotifyInvalidatedDebugBookings — 失效联动安全封装', () => {
  beforeEach(() => {
    notifyMock.mockReset();
  });

  it('展开前后三天 affectedDates 并透传 actor', async () => {
    notifyMock.mockResolvedValue([]);
    await safeNotifyInvalidatedDebugBookings(
      {
        db: fake({}),
        auditService: fake({}),
        outboxService: fake({}),
      },
      {
        nickname: '小鱼',
        sphId: 'SPH-1',
        date: '2026-09-10',
        reason: '直播取消',
        userId: 'u-1',
        userName: '运营甲',
        contextLabel: '不影响直播预约结果',
      },
    );

    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock.mock.calls[0][1]).toEqual({
      nickname: '小鱼',
      sphId: 'SPH-1',
      affectedDates: ['2026-09-09', '2026-09-10', '2026-09-11'],
      reason: '直播取消',
      actor: { userId: 'u-1', userName: '运营甲' },
    });
  });

  it('底层抛出异常时记录 error 日志但不向上抛出', async () => {
    notifyMock.mockRejectedValue(new Error('db down'));
    const logger = { error: jest.fn() };

    await expect(
      safeNotifyInvalidatedDebugBookings(
        {
          db: fake({}),
          auditService: fake({}),
          outboxService: fake({}),
          logger,
        },
        {
          nickname: '小鱼',
          date: '2026-09-10',
          reason: '直播取消',
          contextLabel: '不影响管理动作结果',
        },
      ),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

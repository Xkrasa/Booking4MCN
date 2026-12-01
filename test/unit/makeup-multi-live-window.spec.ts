import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import type { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import {
  allowedMakeupSlotsForLiveStart,
  allowedMakeupSlotsForLiveStarts,
  type CreateMakeupBookingBody,
} from '@shared/makeup-booking';
import { fake } from '../helpers/test-doubles';
import { sqlTextOf } from '../helpers/sql-text';
import { makeupRoom } from '@server/database/schema';

/**
 * 妆造档位窗口在「当日多场直播预约」下的行为（`CONTEXT.md` 的「妆造档位窗口」）。
 *
 * 覆盖的缺陷：窗口原先只按当天**最早那一场**开播时刻算（查询以截断收尾、预检只回一个
 * 开播小时），当天两场时第二场对应的档位在前端被禁用、在后端被 400 拒绝——系统还把运营
 * 往唯一剩下的错误档位上赶。
 *
 * **断言边界**（写明以免读者高估覆盖）：
 * - **不覆盖**「已取消／被替换的场次不参与」：那是 SQL 侧的 status 过滤，本文件的替身不模拟
 *   条件求值，断言不了。该口径由 `ACTIVE_LIVE_BOOKING_STATUSES` 这唯一来源承担。
 * - **不覆盖**锁内复查与真实并发：那是占用接缝的职责，见 `test/unit/makeup-occupancy.spec.ts`。
 * - 时间冻结在 2026-09-11（周五）09:00，保证用例用到的档位都「尚未开始」。
 */

const FROZEN = new Date('2026-09-11T09:00:00+08:00');
const DATE = '2026-09-11';

interface BookingRow {
  startHour: number;
  /** 责任运营校验读这一列（`streamer_score.operator`）；本文件只放行创建路径用 */
  operator?: string;
}

type Chain = {
  from: (target?: unknown) => Chain;
  leftJoin: () => Chain;
  where: () => Chain;
  orderBy: () => Promise<BookingRow[]>;
  limit: (count: number) => Promise<BookingRow[]>;
  for: () => Promise<BookingRow[]>;
  then: (resolve: (value: BookingRow[]) => unknown) => Promise<unknown>;
};

/**
 * 妆造预约服务的替身集合。
 *
 * ⚠️ `limit(n)` **忠实截断**（`rows.slice(0, n)`）——这是本文件能抓住缺陷的关键：
 * 若替身忽略 `limit`，「把 `limit(1)` 加回去」这类回归会让用例照样全绿（替身不模拟前置条件，断言就守不住那个前置）。
 *
 * 同一个链式假件同时服务四种收尾：`.orderBy()` / `.limit(n)` / `.for('update')` / 直接 await
 * ——「当日全部场次」这条查询的收尾是 `.orderBy()`，不以截断结束。
 */
function makeService(rows: BookingRow[], whereArgs?: unknown[]): MakeupBookingService {
  let table: unknown = null;
  const builder: Chain = {
    from: (target?: unknown) => {
      table = target;
      return builder;
    },
    leftJoin: () => builder,
    where: (condition?: unknown) => {
      whereArgs?.push(condition);
      return builder;
    },
    orderBy: () => Promise.resolve(rows),
    limit: (count: number) =>
      Promise.resolve(
        // 房间有效性守卫（票 09）点查 makeup_room：喂一间在用化妆间
        //（本替身不按表键控，故在此按 from 的表分叉；其余查询照旧回预约行）
        table === makeupRoom
          ? ([{ active: true }] as unknown as BookingRow[])
          : rows.slice(0, count),
      ),
    for: () => Promise.resolve(rows),
    then: (resolve) => Promise.resolve(rows).then(resolve),
  };
  const tx = {
    select: () => builder,
    insert: () => ({
      values: () => ({ returning: () => Promise.resolve([{ id: 'mb-new-1' }]) }),
    }),
  };
  const db = {
    select: () => builder,
    // 封禁校验（assertNotMakeupBanned）走原生 SQL；无行即视为未封禁
    execute: () => Promise.resolve([]),
    transaction: (cb: (executor: unknown) => Promise<unknown>) => cb(tx),
  };

  return new MakeupBookingService(
    fake<PostgresJsDatabase>(db),
    fake<ExternalStreamerService>({ getOperatorNameBySphId: async () => null }),
    fake<RoomMaintenanceService>({
      assertMakeupSlotOpen: async () => undefined,
      assertMakeupArtistOpen: async () => undefined,
    }),
    fake<MakeupAttendanceService>({}),
    fake<OutboxService>({ enqueue: async () => undefined }),
    fake<AuditService>({}),
  );
}

function makeBody(
  overrides: Partial<CreateMakeupBookingBody> = {},
): CreateMakeupBookingBody {
  return {
    roomId: 'makeup-room-1',
    bookingDate: DATE,
    slotIndex: 5,
    artistName: '妆造师A',
    associatedSphId: 'sph-a',
    associatedNickname: '主播甲',
    operatorName: '运营甲',
    bookingType: 'streamer',
    ...overrides,
  };
}

beforeAll(() => {
  jest.useFakeTimers();
  jest.setSystemTime(FROZEN);
});

afterAll(() => {
  jest.useRealTimers();
});

describe('妆造档位窗口的集合判定（共享层）', () => {
  it('空入参返回空数组', () => {
    expect(allowedMakeupSlotsForLiveStarts([])).toEqual([]);
  });

  it('单个开播时刻的结果与既有单场判定逐档一致（单场行为零变化）', () => {
    for (const hour of [9, 11, 12, 13, 14, 16, 17, 18, 20, 22, 23]) {
      expect(allowedMakeupSlotsForLiveStarts([hour * 60])).toEqual(
        allowedMakeupSlotsForLiveStart(hour * 60),
      );
    }
  });

  it('11:00 与 20:00 两场 → 只有第 4 档可约（11:00 早于首档，不贡献档位）', () => {
    // 档位后移后首档 13:00 起：11:00 场落在首档之前 → 该场无档位；20:00 场窗口 [18:00,20:00] → 第 4 档
    expect(allowedMakeupSlotsForLiveStart(11 * 60)).toEqual([]);
    expect(allowedMakeupSlotsForLiveStarts([11 * 60, 20 * 60])).toEqual([4]);
  });

  it('并集包含每一场的允许集合（不是取交集，也不是只取首场）', () => {
    const minutes = [9, 11, 14, 17, 20, 23].map((hour) => hour * 60);
    const union = allowedMakeupSlotsForLiveStarts(minutes);
    for (const minute of minutes) {
      for (const index of allowedMakeupSlotsForLiveStart(minute)) {
        expect(union).toContain(index);
      }
    }
  });

  it('逐场独立判定：23:00 那场仍能取到第 5 档，不被 11:00 那场（无档位）影响', () => {
    // 23:00 窗口 [21:00,23:00] 命中第 5 档（20:10-21:40）；11:00 早于首档、贡献空集
    expect(allowedMakeupSlotsForLiveStart(23 * 60)).toEqual([5]);
    expect(allowedMakeupSlotsForLiveStarts([11 * 60, 23 * 60])).toEqual([5]);
  });

  it('早于第一档开始（9:00）的单场：无兜底档位（2026-09-22 业务拍板，过早场次不放行兜底）', () => {
    // 早于 11:00 开播时不存在任何开播前档位；旧实现会兜底放出第 5 档（开播后 9 小时），
    // 业务拍板不允许——过早场次返回空，让提交侧给「开播过早」的明确拒绝
    expect(allowedMakeupSlotsForLiveStart(9 * 60)).toEqual([]);
    expect(allowedMakeupSlotsForLiveStarts([9 * 60])).toEqual([]);
  });

  it('早场 + 晚场（9:00 + 23:00）：晚场兜底保留，早场不再贡献兜底', () => {
    expect(allowedMakeupSlotsForLiveStarts([9 * 60, 23 * 60])).toEqual([5]);
  });
});

describe('妆造预检：返回当日全部场次', () => {
  it('两场（11:00、20:00）都返回，而不是只返回最早那一场', async () => {
    const service = makeService([{ startHour: 11 }, { startHour: 20 }]);
    const res = await service.checkLiveBooking(DATE, 'sph-a', '主播甲');
    expect(res.hasLive).toBe(true);
    expect(res.liveStartHours).toEqual([11, 20]);
  });

  it('单场时数组里只有那一场（与改动前的单值语义等价）', async () => {
    const service = makeService([{ startHour: 14 }]);
    const res = await service.checkLiveBooking(DATE, 'sph-a', '主播甲');
    expect(res.liveStartHours).toEqual([14]);
  });

  it('无场次时返回空数组，仍然给出「先约直播间」的提示', async () => {
    const service = makeService([]);
    const res = await service.checkLiveBooking(DATE, 'sph-a', '主播甲');
    expect(res.hasLive).toBe(false);
    expect(res.liveStartHours).toEqual([]);
    expect(res.message).toContain('还没有直播间预约');
  });

  it('新人试播域：多个试播排班都返回', async () => {
    const service = makeService([{ startHour: 11 }, { startHour: 16 }]);
    const res = await service.checkTrialBooking(DATE, '新人甲');
    expect(res.hasTrial).toBe(true);
    expect(res.trialStartHours).toEqual([11, 16]);
  });
});

describe('妆造创建：档位窗口按当日各场窗口的并集校验', () => {
  it('两场 11:00 + 20:00 时，第 4 档（18:30-20:00）可以创建成功', async () => {
    const service = makeService([
      { startHour: 11, operator: '运营甲' },
      { startHour: 20, operator: '运营甲' },
    ]);
    const res = await service.createBooking(
      makeBody({ slotIndex: 4 }),
      'u-1',
      '运营甲',
    );
    expect(res).toEqual({ status: 'confirmed', message: '预约成功' });
  });

  it('同样两场时，第 3 档（16:20-17:50）被拒，且文案列出两个场次与并集可选档位', async () => {
    const service = makeService([
      { startHour: 11, operator: '运营甲' },
      { startHour: 20, operator: '运营甲' },
    ]);
    const promise = service.createBooking(
      makeBody({ slotIndex: 3 }),
      'u-1',
      '运营甲',
    );
    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('当日场次 11:00、20:00');
    await expect(promise).rejects.toThrow('第4档');
  });

  it('单场 16:00 时第 2 档（14:40-16:10）仍可创建、第 3 档仍被拒（单场行为零变化）', async () => {
    const single = [{ startHour: 16, operator: '运营甲' }];
    await expect(
      makeService(single).createBooking(makeBody({ slotIndex: 2 }), 'u-1', '运营甲'),
    ).resolves.toEqual({ status: 'confirmed', message: '预约成功' });
    await expect(
      makeService(single).createBooking(makeBody({ slotIndex: 3 }), 'u-1', '运营甲'),
    ).rejects.toThrow('当日场次 16:00');
  });

  it('新人试播域：多个试播排班时，落在第二场窗口内的档位可以创建', async () => {
    const service = makeService([{ startHour: 11 }, { startHour: 20 }]);
    const res = await service.createBooking(
      makeBody({
        bookingType: 'trial',
        associatedSphId: '',
        associatedNickname: '新人甲',
        slotIndex: 4,
      }),
      'u-1',
      '运营甲',
    );
    expect(res).toEqual({ status: 'confirmed', message: '预约成功' });
  });

  it('当天没有任何试播排班时仍然拒绝（新人试妆的资格校验未被放宽）', async () => {
    const service = makeService([]);
    await expect(
      service.createBooking(
        makeBody({
          bookingType: 'trial',
          associatedSphId: '',
          associatedNickname: '新人甲',
          slotIndex: 5,
        }),
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('需先预约当天直播间试播');
  });
});

describe('妆造资格：占位 SphID 的记录按昵称兜底（新主播场景）', () => {
  /**
   * 线上实例（2026-10-19，主播甲808）：新主播首次约直播间时数仓还没有 platform_code，
   * 运营只能手填昵称，写入侧落 `NEW_STREAMER`；数仓回填真实 SphID 后，妆造按 ID 严格
   * 匹配就再也找不到那条预约了。修法是「占位值降级为昵称」——存真实 SphID 的记录
   * 仍严格按 ID 匹配，不把同名主播串成一个人。
   */
  it('传了真实 SphID 时，条件同时包含 ID 精确匹配与「占位值 + 昵称」兜底', async () => {
    const whereArgs: unknown[] = [];
    const service = makeService([{ startHour: 20 }], whereArgs);
    const res = await service.checkLiveBooking(DATE, 'SPH_REAL', '主播甲808');
    expect(res.hasLive).toBe(true);

    const text = sqlTextOf(whereArgs);
    expect(text).toContain('streamer_sph_id');
    expect(text).toContain('SPH_REAL');
    // 占位值是降级条件的一部分（新主播手填 / 试播 / 管理员补录三种写入）
    expect(text).toContain('streamer_nickname');
    expect(text).toContain('NEW_STREAMER');
  });

  it('只填昵称（没选主播）时整体按昵称匹配，不注入占位值过滤', async () => {
    const whereArgs: unknown[] = [];
    const service = makeService([{ startHour: 20 }], whereArgs);
    const res = await service.checkLiveBooking(DATE, '', '主播甲808');
    expect(res.hasLive).toBe(true);

    const text = sqlTextOf(whereArgs);
    expect(text).toContain('streamer_nickname');
    expect(text).toContain('主播甲808');
    // 纯昵称提交是页面允许的形态，不该被占位值条件限制
    expect(text).not.toContain('NEW_STREAMER');
  });

  it('占位 SphID 直接提交（如 TRIAL）先归零，按昵称匹配而不是当身份用', async () => {
    const whereArgs: unknown[] = [];
    const service = makeService([{ startHour: 20 }], whereArgs);
    await service.checkLiveBooking(DATE, 'NEW_STREAMER', '主播甲808');

    const text = sqlTextOf(whereArgs);
    // 归零后走纯昵称分支：条件里不应出现「= NEW_STREAMER」
    expect(text).toContain('streamer_nickname');
    expect(text).not.toContain('NEW_STREAMER');
  });
});

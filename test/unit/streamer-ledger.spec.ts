import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  computeActiveMonthlyBans,
  computeMonthlyBanSummaries,
} from '@shared/live-attendance';
import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';

import { fake } from '../helpers/test-doubles';
/**
 * 主播履约台账（管理端）：
 * 1. `computeMonthlyBanSummaries` —— 与封禁列表同源的月度阶梯口径，但保留**全部月份**
 *    （含未达阈值 / 已到期 / 已整人解封），台账按月展示靠它；
 * 2. `getStreamerLedger` —— 按主播取全部违约/迟到场次（含已豁免）+ 按月折算 + 当前封禁。
 *
 * 背景：封禁面板的明细只挂生效封禁，封禁消失后
 * 那些场次既看不到也豁免不了；台账必须**不依赖封禁状态**。
 */
describe('computeMonthlyBanSummaries — 月度阶梯全量视图', () => {
  const today = '2026-09-29';

  it('达阈值且未到期 → active，并按「首次达阈值那天」起算', () => {
    const summaries = computeMonthlyBanSummaries(
      [
        { date: '2026-09-19', verdict: 'breach' },
        { date: '2026-09-28', verdict: 'breach' },
      ],
      today,
      new Set(),
    );
    expect(summaries).toHaveLength(1);
    const m = summaries[0];
    expect(m.month).toBe('2026-09');
    expect(m.banScore).toBe(2);
    expect(m.banDays).toBe(7);
    expect(m.triggerDate).toBe('2026-09-28'); // 第 2 分才达阈值
    expect(m.unbanDate).toBe('2026-10-05');
    expect(m.active).toBe(true);
  });

  it('已过到期日 → 保留该月但 active=false（台账要能看到历史）', () => {
    const summaries = computeMonthlyBanSummaries(
      [
        { date: '2026-08-29', verdict: 'breach' },
        { date: '2026-08-30', verdict: 'breach' },
      ],
      today,
      new Set(),
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0].month).toBe('2026-08');
    expect(summaries[0].banDays).toBe(7);
    expect(summaries[0].unbanDate).toBe('2026-09-06');
    expect(summaries[0].active).toBe(false);
    expect(summaries[0].exempted).toBe(false);
  });

  it('命中整人解封豁免键 → exempted=true 且不 active', () => {
    const summaries = computeMonthlyBanSummaries(
      [
        { date: '2026-09-19', verdict: 'breach' },
        { date: '2026-09-28', verdict: 'breach' },
      ],
      today,
      new Set(['2026-09:7']),
    );
    expect(summaries[0].exempted).toBe(true);
    expect(summaries[0].active).toBe(false);
  });

  it('未达阈值 → banDays/triggerDate/unbanDate 均为 null 且 active=false', () => {
    const summaries = computeMonthlyBanSummaries(
      [{ date: '2026-09-19', verdict: 'breach' }],
      today,
      new Set(),
    );
    expect(summaries[0].banScore).toBe(1);
    expect(summaries[0].banDays).toBeNull();
    expect(summaries[0].triggerDate).toBeNull();
    expect(summaries[0].unbanDate).toBeNull();
    expect(summaries[0].active).toBe(false);
  });

  it('迟到 2 次折 1 分（与封禁列表同一口径）', () => {
    const summaries = computeMonthlyBanSummaries(
      [
        { date: '2026-09-10', verdict: 'late' },
        { date: '2026-09-12', verdict: 'late' },
        { date: '2026-09-15', verdict: 'breach' },
      ],
      today,
      new Set(),
    );
    expect(summaries[0].banScore).toBe(2);
    expect(summaries[0].lateCount).toBe(2);
    expect(summaries[0].breachCount).toBe(1);
    expect(summaries[0].banDays).toBe(7);
  });
});

describe('LiveAttendanceService.getStreamerLedger — 主播维度台账', () => {
  let service: LiveAttendanceService;
  let mockDb: { execute: jest.Mock; select: jest.Mock };
  let bannedItems: unknown[];

  const ledgerRows = [
    {
      booking_id: 'bk-0928',
      booking_date: '2026-09-28',
      start_hour: 20,
      end_hour: 24,
      nickname: '拉丁舞小紫',
      sph_id: 'sphABC',
      verdict: 'breach',
      reason: null,
      waived_at: null,
      waived_by: null,
      waive_reason: null,
      waive_image_url: null,
    },
    {
      booking_id: 'bk-0925',
      booking_date: '2026-09-25',
      start_hour: 19,
      end_hour: 24,
      nickname: '拉丁舞小紫',
      sph_id: 'sphABC',
      verdict: 'breach',
      reason: null,
      waived_at: '2026-09-29T10:35:19+08:00',
      waived_by: '管理员甲',
      waive_reason: '跨天',
      waive_image_url: null,
    },
    {
      booking_id: 'bk-0919',
      booking_date: '2026-09-19',
      start_hour: 6,
      end_hour: 10,
      nickname: '拉丁舞小紫',
      sph_id: 'sphABC',
      verdict: 'breach',
      reason: null,
      waived_at: null,
      waived_by: null,
      waive_reason: null,
      waive_image_url: null,
    },
    {
      booking_id: 'bk-0830',
      booking_date: '2026-08-30',
      start_hour: 13,
      end_hour: 17,
      nickname: '拉丁舞小紫',
      sph_id: 'sphABC',
      verdict: 'breach',
      reason: null,
      waived_at: null,
      waived_by: null,
      waive_reason: null,
      waive_image_url: null,
    },
  ];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-29T16:00:00+08:00'));
    mockDb = { execute: jest.fn(), select: jest.fn() };
    bannedItems = [];
    service = new LiveAttendanceService(
      fake(mockDb),
      fake({}),
      fake({}),
    );
    jest
      .spyOn(service, 'getBannedStreamers')
      .mockImplementation(async () => ({ items: fake<never[]>(bannedItems) }));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('列出全部场次（含已豁免）、按月折算排除已豁免、标记触发场次', async () => {
    mockDb.execute
      .mockResolvedValueOnce(ledgerRows) // 场次明细
      .mockResolvedValueOnce([]); // 整人解封豁免键

    const res = await service.getStreamerLedger('拉丁舞小紫');

    expect(res.found).toBe(true);
    expect(res.nickname).toBe('拉丁舞小紫');
    expect(res.sphId).toBe('sphABC');
    expect(res.banned).toBe(false);
    // 明细含已豁免那条（记录永久保留）
    expect(res.records).toHaveLength(4);
    expect(res.records.find((r) => r.bookingId === 'bk-0925')?.waived).toBe(true);
    expect(res.records.find((r) => r.bookingId === 'bk-0925')?.counted).toBe(false);
    // 折算排除已豁免：9 月只剩 09-19 与 09-28 → 2 分 → 7 天档，起算 09-28
    expect(res.totalBreach).toBe(3);
    expect(res.currentMonthScore).toBe(2);
    const sep = res.months.find((m) => m.month === '2026-09');
    expect(sep?.banScore).toBe(2);
    expect(sep?.triggerDate).toBe('2026-09-28');
    expect(sep?.active).toBe(true);
    // 触发场次标记：09-28 那条
    expect(res.records.find((r) => r.bookingId === 'bk-0928')?.isTrigger).toBe(true);
    // 8 月那条也保留在台账里（封禁早到期）
    const aug = res.months.find((m) => m.month === '2026-08');
    expect(aug?.banScore).toBe(1);
    expect(aug?.banDays).toBeNull();
  });

  it('当前封禁中：把封禁项的描述带回（含手动永久封禁）', async () => {
    mockDb.execute
      .mockResolvedValueOnce(ledgerRows)
      .mockResolvedValueOnce([]);
    bannedItems = [
      {
        sphId: 'sphABC',
        nickname: '拉丁舞小紫',
        banType: 'monthly_auto',
        banReason: '2026-09 月折算违约 2 分（违约 2 次 + 迟到 0 次折算），2026-09-28 起封禁 7 天',
      },
    ];

    const res = await service.getStreamerLedger('sphABC');

    expect(res.banned).toBe(true);
    expect(res.bannedLabel).toContain('封禁 7 天');
  });

  it('整人解封后：该月 exempted 且不 active，但场次仍在（台账不依赖封禁状态）', async () => {
    mockDb.execute
      .mockResolvedValueOnce(ledgerRows)
      .mockResolvedValueOnce([{ scope_key: '2026-09:7' }]);

    const res = await service.getStreamerLedger('拉丁舞小紫');

    const sep = res.months.find((m) => m.month === '2026-09');
    expect(sep?.exempted).toBe(true);
    expect(sep?.active).toBe(false);
    expect(res.records).toHaveLength(4);
  });

  it('空关键词 → 400', async () => {
    await expect(service.getStreamerLedger('   ')).rejects.toThrow('请提供主播昵称或 SphID');
  });
});

/* ============================================================
 * 口径一致性守护（验收补充）
 * ============================================================ */

describe('台账与封禁列表的口径一致性', () => {
  it('computeActiveMonthlyBans ≡ computeMonthlyBanSummaries 的「仅生效」视图（单源化守护）', () => {
    const records = [
      { date: '2026-07-10', verdict: 'breach' }, // 未达阈值
      { date: '2026-08-29', verdict: 'breach' }, // 8 月：已过期
      { date: '2026-08-30', verdict: 'breach' },
      { date: '2026-09-19', verdict: 'breach' }, // 9 月：生效中（起算 09-28 → 10-05）
      { date: '2026-09-28', verdict: 'breach' },
    ];
    const today = '2026-09-29';

    for (const exemptedKeys of [new Set<string>(), new Set(['2026-09:7'])]) {
      const active = computeActiveMonthlyBans(records, today, exemptedKeys);
      const derived = computeMonthlyBanSummaries(records, today, exemptedKeys)
        .filter((s) => s.active && s.banDays !== null)
        .map((s) => ({
          month: s.month,
          triggerDate: s.triggerDate,
          banScore: s.banScore,
          breachCount: s.breachCount,
          lateCount: s.lateCount,
          banDays: s.banDays,
          unbanDate: s.unbanDate,
        }));
      expect(active).toEqual(derived);
    }

    // 顺带钉住语义：无豁免时 9 月生效；豁免该月该档后不再生效（8 月的过期档不算生效）
    expect(computeActiveMonthlyBans(records, today, new Set())).toHaveLength(1);
    expect(
      computeActiveMonthlyBans(records, today, new Set(['2026-09:7'])),
    ).toHaveLength(0);
  });

  it('台账查询排除试播（trial）场次——与封禁聚合口径一致（文本断言守护）', () => {
    // 口径必须与 listMonthlyLiveAttendanceRecords（`booking_type <> 'trial'`）
    // 及 waiveAttendance（「试播场次…无需豁免」）一致，否则台账折算分与真实封禁对不上。
    // 这里用文本断言守护：删掉/改错该过滤条件即红（单测的 mock 走不到 SQL 层）。
    const src = readFileSync(
      path.resolve(
        __dirname,
        '../../server/modules/live-attendance/live-attendance.service.ts',
      ),
      'utf8',
    );
    const ledgerStart = src.indexOf('async getStreamerLedger(');
    const ledgerEnd = src.indexOf('async unbanMonthly(');
    expect(ledgerStart).toBeGreaterThan(-1);
    expect(ledgerEnd).toBeGreaterThan(ledgerStart);

    const ledgerBody = src.slice(ledgerStart, ledgerEnd);
    expect(ledgerBody).toContain("AND lb.booking_type <> 'trial'");
    // 封禁聚合侧同样保留该过滤（两处一致才算口径对齐）
    expect(src).toContain("AND lb.booking_type <> 'trial'${liveWhere}");
  });
});

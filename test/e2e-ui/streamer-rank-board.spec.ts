import { test, expect, type Page } from '@playwright/test';
import { fulfill, installIdentityMocks, installBookingMocks, type E2EProfile } from './support/mock-backend';

/**
 * 主播周期榜走查（排班总览 → 主播数据 → 流水 / 时长排名）。
 *
 * 锚点：
 * - 维度与指标是两排 segmented 按钮（日/月/年、流水/时长）；
 * - 榜行是 `<button aria-expanded>`，点开就地展开该主播本周预约；
 * - `degraded` 时必须出现「不用折算兜底」的说明，而不是一张空榜。
 */

const RANK_PROFILE: E2EProfile = {
  userId: 'u-rank',
  name: '看板用户',
  roles: ['operator'],
  permissions: ['live_booking.create', 'makeup_booking.create', 'debug_booking.create', 'schedule.read', 'schedule.feedback', 'live_wall.read'],
};

function rankBody(
  metric: 'revenue' | 'duration',
  dimension: 'day' | 'month' | 'year' = 'month',
) {
  const periods = {
    day: { periodStart: '2026-11-04', periodEnd: '2026-11-04' },
    month: { periodStart: '2026-11-01', periodEnd: '2026-11-30' },
    year: { periodStart: '2026-01-01', periodEnd: '2026-12-31' },
  };
  return {
    dimension,
    metric,
    ...periods[dimension],
    scope: 'all_warehouse',
    items: [
      { sphId: 'sph-1', nickname: '颂一sally', rank: 1, revenue: 48900, duration: 14.6 },
      { sphId: 'sph-2', nickname: '舒雨21', rank: 2, revenue: 31240, duration: 12.1 },
    ],
    metricAsOf: '2026-11-04T13:00:00.000Z',
    settledThrough: '2026-11-03',
    isPartial: true,
    degraded: false,
  };
}

const WEEK_BODY = {
  weekStart: '2026-11-02',
  weekEnd: '2026-11-08',
  bookings: [
    {
      id: 'w-1',
      bookingDate: '2026-11-02',
      roomName: 'B12-A1',
      startHour: 20,
      endHour: 23,
      operatorName: '小李',
      status: 'confirmed',
      revenue: 5000,
      duration: 3,
    },
  ],
  totals: { revenue: 5000, duration: 3, bookedHours: 3, count: 1 },
  degraded: { metrics: false },
};

async function openRankBoard(page: Page, degraded = false) {
  await installBookingMocks(page);
  await installIdentityMocks(page, RANK_PROFILE);
  await page.route('**/api/admin/dashboard/streamer-rank**', (route) => {
    const url = new URL(route.request().url());
    const metric = url.searchParams.get('metric') === 'duration' ? 'duration' : 'revenue';
    const rawDimension = url.searchParams.get('dimension');
    const dimension =
      rawDimension === 'day' || rawDimension === 'year' ? rawDimension : 'month';
    const body = rankBody(metric, dimension);
    route.fulfill(fulfill(degraded ? { ...body, items: [], degraded: true } : body));
  });
  await page.route('**/api/live-wall/streamer-week**', (route) => route.fulfill(fulfill(WEEK_BODY)));
  await page.route('**/api/admin/dashboard/operator-group**', (route) =>
    route.fulfill(fulfill({
      dimension: 'week',
      periodStart: '2026-11-02',
      periodEnd: '2026-11-08',
      groups: [],
      unmatched: [],
    })),
  );
  // 排班总览自身的请求：给最小可用响应，避免页面停在错误态
  await page.route('**/api/admin/schedule/weekly-range**', (route) =>
    route.fulfill(
      fulfill({ startDate: '2026-11-02', dates: [], dailySchedule: {}, maintenanceByDate: {}, degraded: {} }),
    ),
  );
  await page.route(/\/api\/admin\/dashboard(?:\?.*)?$/, (route) =>
    route.fulfill(
      fulfill({ rankings: [], dailyStats: [], revenueMonth: '2026-10' }),
    ),
  );

  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: '数据看板', exact: true }).click();
  await page.getByRole('button', { name: '流水 / 时长排名' }).click();
}

test.describe('主播周期榜', () => {
  test('提供日/月/年维度，切换后回到当期并请求对应区间', async ({ page }) => {
    await openRankBoard(page);

    await expect(page.getByRole('button', { name: '日', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '月', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '年', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '周', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: '年', exact: true }).click();
    await expect(page.getByText('2026 年', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /颂一sally/ })).toBeVisible();
  });

  test('默认按流水分排名，切到时长后主值变成小时', async ({ page }) => {
    await openRankBoard(page);

    const firstRow = page.getByRole('button', { name: /颂一sally/ });
    await expect(firstRow).toBeVisible();
    await expect(firstRow).toContainText('¥48,900');
    await expect(page.getByText('含今日未结算数据')).toBeVisible();

    await page.getByRole('button', { name: '时长', exact: true }).first().click();

    await expect(page.getByRole('button', { name: /颂一sally/ })).toContainText('14.6h');
  });

  test('点榜行展开该主播本周预约，再点收起', async ({ page }) => {
    await openRankBoard(page);

    const firstRow = page.getByRole('button', { name: /颂一sally/ });
    await firstRow.click();

    await expect(page.getByText('本周流水')).toBeVisible();
    await expect(page.getByText('¥5,000').first()).toBeVisible();

    await firstRow.click();
    await expect(page.getByText('本周流水')).toHaveCount(0);
  });

  test('数仓不可用：显示数仓暂不可用说明，而不是一张看起来正常的空榜', async ({ page }) => {
    await openRankBoard(page, true);

    await expect(page.getByText(/数仓暂不可用，当前周期榜单暂无数据/)).toBeVisible();
    await expect(page.getByText('数仓暂不可用', { exact: true })).toBeVisible();
  });
});

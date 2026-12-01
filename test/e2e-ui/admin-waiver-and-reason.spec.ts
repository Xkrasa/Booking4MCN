import { test, expect, type Page } from '@playwright/test';
import { fulfill, installBookingMocks } from './support/mock-backend';

/**
 * #5 单场违约豁免 + #15 考勤人工原因 的管理端走查卷。
 *
 * 断言口径（行为级，不锁像素）：豁免弹窗的两模式可切换、原因必填的门禁、
 * 提交体携带原因、明细与记录区的豁免留痕、考勤原因列的回填与提交。
 * 运行口径见 `playwright.config.ts`（复用本地 devServer 或让 config 自起）。
 */

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';

const VIOL_OPEN = '11111111-1111-4111-8111-111111111111';
const VIOL_WAIVED = '22222222-2222-4222-8222-222222222222';

const WAIVE_REASON_PLACEHOLDER = '例如：当场系误判，聊天记录已核实';
const ATTENDANCE_REASON_PLACEHOLDER = '如：堵车 / 补妆超时';

const MAKEUP_BAN_ITEM = {
  id: 'ban-e2e-1',
  nickname: 'E2E 妆造主播',
  sphId: 'sph-e2e-1',
  banReason: '累计折算违约4次，已达永久封禁门槛（违约4次），永久封禁妆造预约',
  bannedBy: '系统自动',
  createdAt: '2026-09-28T02:00:00.000Z',
  violations: [
    {
      bookingId: VIOL_OPEN,
      bookingDate: '2026-09-01',
      slotIndex: 2,
      slotName: '第2档 14:40-16:10',
      artistName: '许诺',
      verdict: 'breach',
      waived: false,
      waiveReason: null,
      reason: '设备故障',
    },
    {
      bookingId: VIOL_WAIVED,
      bookingDate: '2026-09-05',
      slotIndex: 3,
      slotName: '第3档 16:20-17:50',
      artistName: '许诺',
      verdict: 'late',
      waived: true,
      waiveReason: '误判核实',
      reason: null,
    },
  ],
};

const LIVE_BAN_ITEM = {
  id: 'live-ban-e2e-1',
  nickname: 'E2E 直播主播',
  sphId: 'sph-live-e2e',
  banType: 'monthly_auto',
  month: '2026-09',
  triggerDate: '2026-09-26',
  banDays: 7,
  breachCount: 2,
  lateCount: 0,
  banScore: 2,
  banReason: '2026-09 月折算违约 2 分，2026-09-26 起封禁 7 天',
  autoUnbanDate: '2026-10-03',
  violations: [
    {
      bookingId: VIOL_OPEN,
      bookingDate: '2026-09-25',
      startHour: 20,
      endHour: 22,
      verdict: 'breach',
      operatorName: '运营A',
      reason: '设备故障',
      waived: false,
      waiveReason: null,
    },
    {
      bookingId: VIOL_WAIVED,
      bookingDate: '2026-09-26',
      startHour: 20,
      endHour: 22,
      verdict: 'late',
      operatorName: '运营A',
      reason: null,
      waived: true,
      waiveReason: '误判',
    },
  ],
};

const MAKEUP_ATTENDANCE_ITEMS = [
  {
    bookingId: VIOL_OPEN,
    bookingDate: '2026-09-28',
    slotIndex: 2,
    slotName: '第2档 14:40-16:10',
    slotStartTime: '12:45',
    artistName: '许诺',
    associatedStreamer: 'E2E 妆造主播',
    attendanceStatus: null,
    recorded: false,
    reason: null,
    waived: false,
  },
  {
    bookingId: VIOL_WAIVED,
    bookingDate: '2026-09-28',
    slotIndex: 3,
    slotName: '第3档 16:20-17:50',
    slotStartTime: '14:30',
    artistName: '许诺',
    associatedStreamer: 'E2E 已豁免主播',
    attendanceStatus: 'late',
    recorded: true,
    actualArriveTime: '14:35',
    verdict: 'late',
    reason: '补妆超时',
    waived: true,
  },
];

interface CapturedBodies {
  makeupWaive?: unknown;
  liveWaive?: unknown;
  attendanceRecord?: unknown;
}

/** 本轮新增接口的 mock；返回捕获的请求体供断言 */
async function setupAdminMocks(page: Page): Promise<CapturedBodies> {
  const captured: CapturedBodies = {};
  await installBookingMocks(page);

  await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) =>
    route.fulfill(fulfill({ rooms: [], timeSlots: [] })),
  );
  await page.route('**/api/admin/makeup-bans', (route) =>
    route.fulfill(fulfill({ items: [MAKEUP_BAN_ITEM] })),
  );
  await page.route('**/api/admin/ban-lift-records*', (route) =>
    route.fulfill(
      fulfill({
        items: [
          {
            id: 'rec-1',
            domain: 'makeup',
            kind: 'unban',
            nickname: 'E2E 妆造主播',
            sphId: 'sph-e2e-1',
            scopeLabel: '累计折算违约 4 分',
            reason: '误判核实无需封禁',
            imageUrl: null,
            operatorName: '管理员张三',
            createdAt: '2026-09-28T03:00:00.000Z',
          },
          {
            id: 'rec-2',
            domain: 'makeup',
            kind: 'waive',
            nickname: 'E2E 妆造主播',
            sphId: 'sph-e2e-1',
            scopeLabel: '2026-09-05 第3档 16:20-17:50',
            reason: '聊天记录核实为误判',
            imageUrl: 'https://example.com/e2e-chat.png',
            operatorName: '管理员张三',
            createdAt: '2026-09-28T04:00:00.000Z',
          },
        ],
      }),
    ),
  );
  await page.route('**/api/live-attendance/banned-streamers/detail', (route) =>
    route.fulfill(fulfill({ items: [LIVE_BAN_ITEM] })),
  );
  await page.route('**/api/admin/makeup-attendance/waive', (route) => {
    captured.makeupWaive = route.request().postDataJSON();
    return route.fulfill(
      fulfill({
        success: true,
        message: 'E2E：已豁免 1 场违约记录',
        waivedCount: 1,
        banLifted: false,
      }),
    );
  });
  await page.route('**/api/live-attendance/waive', (route) => {
    captured.liveWaive = route.request().postDataJSON();
    return route.fulfill(
      fulfill({
        success: true,
        message: 'E2E：已豁免 1 场违约记录',
        waivedCount: 1,
        banLifted: true,
      }),
    );
  });
  await page.route(/\/api\/admin\/makeup-attendance(\?.*)?$/, (route) => {
    if (route.request().method() === 'POST') {
      captured.attendanceRecord = route.request().postDataJSON();
      return route.fulfill(
        fulfill({ success: true, message: 'E2E：考勤已录入', verdict: 'late' }),
      );
    }
    return route.fulfill(fulfill(MAKEUP_ATTENDANCE_ITEMS));
  });

  return captured;
}

test.beforeEach(async ({ context }) => {
  // 卷内首个用例会撞上 vite 冷启动（依赖预构建），默认 60s 不够
  test.setTimeout(180_000);
  await context.addCookies([
    {
      name: 'suda-csrf-token',
      value: csrfToken,
      domain: 'localhost',
      path: '/',
    },
  ]);
  await context.addInitScript((token) => {
    (window as Window & { _userInfo?: Record<string, unknown> })._userInfo = {
      user_id: '1000000000000002',
      name: '管理员乙',
      userName: '管理员乙',
    };
    Object.defineProperty(window, 'csrfToken', { value: token });
  }, csrfToken);
});

/** 打开「数据与系统管理」页签，点左侧导航切换模块，并按需点进指定二级子页签 */
async function openGroup(page: Page, groupTitle: string, subTabName?: string) {
  await page.goto('admin/schedule');
  await page.getByRole('tab', { name: '数据与系统管理' }).click();
  await page.getByRole('button', { name: groupTitle }).click();
  if (subTabName) {
    await page.getByRole('tab', { name: subTabName }).click();
  }
}

test('妆造封禁：明细显示豁免标记；按场次豁免需填原因且提交携带原因', async ({
  page,
}) => {
  const captured = await setupAdminMocks(page);
  await openGroup(page, '封禁与风控', '妆造封禁');

  await expect(page.getByText('E2E 妆造主播')).toBeVisible({ timeout: 15 * 1000 });
  // 明细：已豁免场次保留并带豁免原因；人工原因（#15）也一并展示
  await expect(page.getByText('已豁免：误判核实')).toBeVisible();
  await expect(page.getByText('原因：设备故障')).toBeVisible();

  // 打开解除弹窗：整人解封模式，并提示单场豁免请直接在明细行操作
  await page.getByRole('button', { name: '解除封禁' }).click();
  await expect(page.getByText('解除妆造封禁')).toBeVisible();
  await expect(page.getByRole('button', { name: '确认解除' })).toBeVisible();
  await page.getByRole('button', { name: '取消' }).click();

  // 明细行单场豁免：已豁免行不再出现「豁免」按钮（仅未豁免那 1 行有），未填原因时确认禁用
  const waiveBtns = page.getByRole('button', { name: '豁免', exact: true });
  await expect(waiveBtns).toHaveCount(1);
  await waiveBtns.first().click();
  await expect(page.getByText('豁免违约记录')).toBeVisible();

  const submit = page.getByRole('button', { name: '确认豁免' });
  await expect(submit).toBeDisabled();
  await page.getByPlaceholder(WAIVE_REASON_PLACEHOLDER).fill('聊天记录核实为误判');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.getByText('E2E：已豁免 1 场违约记录')).toBeVisible();
  expect(captured.makeupWaive).toMatchObject({
    bookingIds: [VIOL_OPEN],
    reason: '聊天记录核实为误判',
  });
});

test('解除与豁免记录：展开后展示两类留痕，聊天图可放大', async ({ page }) => {
  await setupAdminMocks(page);
  await openGroup(page, '封禁与风控', '妆造封禁');
  await expect(page.getByText('E2E 妆造主播')).toBeVisible({ timeout: 15 * 1000 });

  await page.getByRole('button', { name: /解除与豁免记录/ }).click();
  await expect(page.getByText('整人解封')).toBeVisible();
  await expect(page.getByText('单场豁免')).toBeVisible();
  await expect(page.getByText('误判核实无需封禁')).toBeVisible();
  await expect(page.getByText('累计折算违约 4 分')).toBeVisible();
  await expect(page.getByText('聊天记录核实为误判')).toBeVisible();

  await page.getByRole('button', { name: '查看' }).first().click();
  await expect(page.getByAltText('聊天记录图')).toBeVisible();
});

test('妆造考勤录入：原因列回填已保存值；录入时原因随请求提交；已豁免行有标记', async ({
  page,
}) => {
  const captured = await setupAdminMocks(page);
  await openGroup(page, '考勤管理', '妆造考勤');

  await expect(page.getByText('第2档 14:40-16:10')).toBeVisible({
    timeout: 15 * 1000,
  });
  await expect(page.getByText('已豁免', { exact: true })).toBeVisible();

  const reasonInputs = page.locator(
    `input[placeholder="${ATTENDANCE_REASON_PLACEHOLDER}"]`,
  );
  await expect(reasonInputs).toHaveCount(2);
  await expect(reasonInputs.nth(1)).toHaveValue('补妆超时');

  await page.locator('input[type="time"]').first().fill('12:50');
  await reasonInputs.first().fill('堵车');
  await page.getByRole('button', { name: '录入' }).first().click();

  await expect(page.getByText('E2E：考勤已录入')).toBeVisible();
  expect(captured.attendanceRecord).toMatchObject({
    bookingId: VIOL_OPEN,
    arriveTime: '12:50',
    reason: '堵车',
  });
});

test('直播封禁：明细保留豁免标记；豁免提交到直播端点并提示自动解除', async ({
  page,
}) => {
  const captured = await setupAdminMocks(page);
  await openGroup(page, '封禁与风控');
  // 「直播间封禁」是默认页签
  await expect(page.getByText('E2E 直播主播')).toBeVisible({ timeout: 15 * 1000 });
  await expect(page.getByText('已豁免：误判')).toBeVisible();

  await page.getByRole('button', { name: '解除本月封禁' }).click();
  await expect(page.getByText('解除封禁与违约限制？')).toBeVisible();
  await expect(page.getByRole('button', { name: '确认提前解封' })).toBeVisible();
  await page.getByRole('button', { name: '取消' }).click();

  // 明细行单场豁免：已豁免行不再出现「豁免」按钮（仅未豁免那 1 行有）
  const waiveBtns = page.getByRole('button', { name: '豁免', exact: true });
  await expect(waiveBtns).toHaveCount(1);
  await waiveBtns.first().click();
  await expect(page.getByText('豁免违约记录')).toBeVisible();
  await page.getByPlaceholder(WAIVE_REASON_PLACEHOLDER).fill('聊天记录核实为误判');
  await page.getByRole('button', { name: '确认豁免' }).click();

  await expect(page.getByText('E2E：已豁免 1 场违约记录')).toBeVisible();
  expect(captured.liveWaive).toMatchObject({
    bookingIds: [VIOL_OPEN],
    reason: '聊天记录核实为误判',
  });
});

test('直播封禁：违规明细行可直接「豁免」某条违约（原因必填门禁），无需先进解除弹窗', async ({
  page,
}) => {
  const captured = await setupAdminMocks(page);
  await openGroup(page, '封禁与风控');
  await expect(page.getByText('E2E 直播主播')).toBeVisible({ timeout: 15 * 1000 });

  // 行级入口：未豁免的那条显示精确「豁免」按钮（已豁免的只有标记，无按钮）
  await page.getByRole('button', { name: '豁免', exact: true }).first().click();
  await expect(page.getByText('豁免违约记录')).toBeVisible();

  const submit = page.getByRole('button', { name: '确认豁免' });
  await expect(submit).toBeDisabled();
  await page
    .getByPlaceholder(WAIVE_REASON_PLACEHOLDER)
    .fill('聊天记录核实为误判');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.getByText('E2E：已豁免 1 场违约记录')).toBeVisible();
  expect(captured.liveWaive).toMatchObject({
    bookingIds: [VIOL_OPEN],
    reason: '聊天记录核实为误判',
  });
});

test('妆造封禁：违规明细行可直接「豁免」某条违约并提交到妆造端点', async ({
  page,
}) => {
  const captured = await setupAdminMocks(page);
  await openGroup(page, '封禁与风控', '妆造封禁');
  await expect(page.getByText('E2E 妆造主播')).toBeVisible({ timeout: 15 * 1000 });

  await page.getByRole('button', { name: '豁免', exact: true }).first().click();
  await expect(page.getByText('豁免违约记录')).toBeVisible();
  await page.getByPlaceholder(WAIVE_REASON_PLACEHOLDER).fill('误判核实');
  await page.getByRole('button', { name: '确认豁免' }).click();

  await expect(page.getByText('E2E：已豁免 1 场违约记录')).toBeVisible();
  expect(captured.makeupWaive).toMatchObject({
    bookingIds: [VIOL_OPEN],
    reason: '误判核实',
  });
});

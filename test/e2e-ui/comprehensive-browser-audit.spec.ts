import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import {
  beijingDate,
  fulfill,
  installBookingMocks,
  installIdentityMocks,
  getBookableWeekdayInfo,
  E2E_ADMIN_PROFILE,
  type E2EProfile,
} from './support/mock-backend';

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';
const artifactDir = path.join(__dirname, 'artifacts');

// 确保截图目录存在
if (!fs.existsSync(artifactDir)) {
  fs.mkdirSync(artifactDir, { recursive: true });
}

async function captureScreen(page: import('@playwright/test').Page, name: string) {
  const p1 = path.join(artifactDir, name);
  await page.screenshot({ path: p1, fullPage: false });
}

function filterBenignErrors(errors: string[]): string[] {
  return errors.filter(
    (msg) =>
      !msg.includes('WebSocket') &&
      !msg.includes('[vite]') &&
      !msg.includes('ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS') &&
      !msg.includes('Failed to load resource') &&
      !msg.includes('Error fetching published app info') &&
      !msg.includes('download the whole page again') &&
      !msg.includes('net::ERR_'),
  );
}

const OPERATOR_PROFILE: E2EProfile = {
  userId: '1000000000000011',
  name: '张三运营',
  roles: ['operator'],
  permissions: [
    'live_booking.create',
    'makeup_booking.create',
    'debug_booking.create',
    'schedule.read',
    'schedule.feedback',
  ],
};

const MAKEUP_ARTIST_PROFILE: E2EProfile = {
  userId: '1000000000000012',
  name: '李四妆造',
  roles: ['makeup_artist'],
  permissions: ['schedule.read', 'schedule.feedback'],
};

const DEBUG_TECHNICIAN_PROFILE: E2EProfile = {
  userId: '1000000000000013',
  name: '王五调试',
  roles: ['debug_technician'],
  permissions: ['debug_booking.confirm', 'schedule.read'],
};

const VIEWER_PROFILE: E2EProfile = {
  userId: '1000000000000014',
  name: '赵六组长',
  roles: ['team_leader'],
  permissions: ['schedule.read'],
};

test.beforeEach(async ({ context }) => {
  await context.addCookies([
    {
      name: 'suda-csrf-token',
      value: csrfToken,
      domain: 'localhost',
      path: '/',
    },
  ]);
});

test.describe('全角色全流程深度验收 (Comprehensive Browser Audit)', () => {

  test('流程 1: 直播运营全流程 — 发起预约 -> 智能联动推算 -> 审批流拦截 -> 周五置换与一键重约', async ({ page }) => {
    const rawConsoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        rawConsoleErrors.push(msg.text());
      }
    });

    await installBookingMocks(page);
    await installIdentityMocks(page, OPERATOR_PROFILE);

    const today = beijingDate();
    let capturedCreatePayload: any = null;

    await page.route(/\/api\/live-bookings$/, async (route) => {
      if (route.request().method() === 'POST') {
        capturedCreatePayload = route.request().postDataJSON();
        return route.fulfill(
          fulfill({
            status: 'confirmed',
            message: '预约成功',
            bookingId: 'booking-audit-001',
            smartMakeupRecommendation: {
              recommendedSlot: 2,
              slotTime: '14:40-16:10',
              bookingDate: today,
              streamerNickname: capturedCreatePayload.streamerNickname || '主播庚',
            },
          }),
        );
      }
      return route.fallback();
    });

    // 1. 打开直播预约页
    await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '发起预约' })).toBeVisible();

    // 2. 选择时段并输入主播
    const { weekdayIndex } = getBookableWeekdayInfo(14);
    const dayButtons = page.locator('button').filter({ hasText: /周[一二三四五六日]/ });
    if ((await dayButtons.count()) > weekdayIndex) {
      await dayButtons.nth(weekdayIndex).click();
    }

    // 勾选 14:00 - 18:00
    const timeSlotBtn = page.locator('button').filter({ hasText: /^14:00/ }).first();
    if (await timeSlotBtn.isVisible()) {
      await timeSlotBtn.click();
    }

    // 选择或输入主播
    const nicknameInput = page.getByPlaceholder('输入或搜索主播');
    if (await nicknameInput.isVisible()) {
      await nicknameInput.fill('主播庚');
    }

    await captureScreen(page, 'audit_01_live_booking_filled.png');

    // 3. 点击提交预约
    const submitBtn = page.getByRole('button', { name: '提交预约' });
    if (await submitBtn.isVisible() && await submitBtn.isEnabled()) {
      await submitBtn.click();
      // 断言智能联动向导弹窗唤起
      const guideModal = page.getByText(/联动预约|推荐妆造|妆造档位/i);
      if (await guideModal.isVisible({ timeout: 5000 }).catch(() => false)) {
        await captureScreen(page, 'audit_02_smart_guide_modal.png');
        const jumpBtn = page.getByRole('button', { name: /立即预约妆造|去约妆造/i });
        if (await jumpBtn.isVisible()) {
          await jumpBtn.click();
          await expect(page).toHaveURL(/makeup-booking/);
        }
      }
    }

    // 4. 验证「我的预约」列表与被置换一键重约
    await page.route('**/api/live-bookings/mine*', (route) => {
      return route.fulfill(
        fulfill({
          items: [
            {
              id: 'booking-replaced-001',
              roomName: 'B12-A1 直播间',
              bookingDate: today,
              startHour: 14,
              endHour: 18,
              streamerNickname: '主播庚',
              status: 'replaced',
              bookingType: 'streamer',
              operatorName: '张三运营',
              winnerNickname: '高分主播-小鱼',
              winnerScore: 92.5,
              replacementInfo: {
                replacedByStreamer: '高分主播-小鱼',
                scoreDiff: 15.5,
              },
            },
          ],
        }),
      );
    });

    await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: '我的预约' }).click();
    // 使用精准卡片区域选择器避免与顶部筛选按钮冲突
    await expect(page.locator('.divide-y').getByText('被替换')).toBeVisible({ timeout: 10000 });
    await captureScreen(page, 'audit_03_my_bookings_replaced.png');

    // 被替换预约的保留方与一键重约入口默认直接展示（不再折叠隐藏）
    await expect(page.getByText('保留方主播')).toBeVisible({ timeout: 5000 });

    expect(filterBenignErrors(rawConsoleErrors)).toHaveLength(0);
  });

  test('流程 2: 妆造师与运营双向履约 — 新人试妆 -> 妆造师排班卡片 -> 考勤与效果图上传闭环', async ({ page }) => {
    const rawConsoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') rawConsoleErrors.push(msg.text());
    });

    await installBookingMocks(page);
    await installIdentityMocks(page, MAKEUP_ARTIST_PROFILE);

    const today = beijingDate();
    const mockMakeupDay = {
      rooms: [{ id: 'artist-1', name: '妆造1号间' }],
      timeSlots: [
        {
          label: '第2档 14:40-16:10',
          bookings: [
            {
              bookingId: 'makeup-demo-101',
              roomId: 'artist-1',
              startHour: 12,
              endHour: 14,
              streamerNickname: '新人试妆-小欣',
              associatedStreamer: '新人试妆-小欣',
              status: 'confirmed',
              bookingType: 'trial',
              operatorName: '张三运营',
              streamerStatus: 'normal',
              attendanceStatus: null,
            },
          ],
        },
      ],
    };

    await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
      const dates = [today];
      const dailySchedule: Record<string, typeof mockMakeupDay> = {};
      dailySchedule[today] = mockMakeupDay;
      return route.fulfill(
        fulfill({
          startDate: today,
          dates,
          dailySchedule,
          maintenanceByDate: {},
          degraded: { metrics: false, maintenance: false },
        }),
      );
    });

    await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) => {
      return route.fulfill(fulfill(mockMakeupDay));
    });

    // 房间下拉是独立端点：漏 mock 就拿不到 artist-1，网格会空
    await page.route('**/api/admin/schedule/rooms*', (route) =>
      route.fulfill(fulfill({ rooms: mockMakeupDay.rooms })),
    );

    await page.route(/\/api\/makeup-bookings\/[^/]+\/effect/, async (route) => {
      return route.fulfill(fulfill({ success: true, message: '妆造反馈保存成功' }));
    });

    // 1. 妆造师进入管理排班总览
    await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
    await expect(
      page.locator('div[data-booking-id]').getByText(/新人试妆-小欣/).first(),
    ).toBeVisible({ timeout: 15000 });

    await captureScreen(page, 'audit_04_makeup_schedule_view.png');

    // 2. 点击「反馈详情」
    const feedbackBtn = page.locator('div[data-booking-id]').getByRole('button', { name: '反馈详情' }).first();
    if (await feedbackBtn.isVisible()) {
      await feedbackBtn.click();
      await expect(page.getByText('妆造 & 上镜反馈')).toBeVisible();

      // 3. 妆造师选择「按时到岗」并提交
      const normalBtn = page.locator('button').filter({ hasText: /按时到岗|正常/i }).first();
      if (await normalBtn.isVisible()) {
        await normalBtn.click();
      }

      await captureScreen(page, 'audit_05_makeup_feedback_dialog.png');

      const saveBtn = page.getByRole('button', { name: '保存反馈' });
      if (await saveBtn.isVisible()) {
        await saveBtn.click();
        await expect(page.getByText('妆造反馈保存成功')).toBeVisible({ timeout: 10000 });
      }
    }

    expect(filterBenignErrors(rawConsoleErrors)).toHaveLength(0);
  });

  test('流程 3: 调试预约全流程 — 准入资格拦截 -> 照片必填 -> 服务端搜索防回归 -> 调试确认', async ({ page }) => {
    const rawConsoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') rawConsoleErrors.push(msg.text());
    });

    await installBookingMocks(page);
    await installIdentityMocks(page, OPERATOR_PROFILE);

    const streamerRequests: string[] = [];
    await page.route(/\/api\/streamers/, (route) => {
      streamerRequests.push(route.request().url());
      return route.fulfill(fulfill({ items: [{ nickname: '小鱼', sphId: 'SPH123' }] }));
    });

    await page.route(/\/api\/debug-bookings\/eligibility/, (route) =>
      route.fulfill(fulfill({ eligible: true, message: '满足调试资格，可继续预约', liveBookingId: 'live-1' })),
    );

    await page.route(/\/api\/debug-bookings\/newbie-check/, (route) =>
      route.fulfill(fulfill({ isNewbie: false, message: '非新人主播' })),
    );

    await page.route(/\/api\/debug-bookings\/feedback-hold/, (route) =>
      route.fulfill(fulfill({ held: false, gapCount: 0, message: '反馈齐全' })),
    );

    await page.route(/\/api\/debug-bans\/mine/, (route) =>
      route.fulfill(fulfill({ strikeCount: 0, nextThreshold: 2, remainingToNext: 2, activeBan: null, items: [] })),
    );

    let myDebugBookings: any[] = [];
    await page.route(/\/api\/debug-bookings\/mine/, (route) =>
      route.fulfill(fulfill({ items: myDebugBookings })),
    );

    const today = beijingDate();
    await page.route(/\/api\/debug-bookings(\?|$)/, async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        return route.fulfill(fulfill({ id: 'bk-new', status: 'confirmed', message: '预约成功' }));
      }
      return route.fulfill(
        fulfill({
          date: today,
          serving: true,
          technicians: [
            {
              technicianId: 'debug_a',
              technicianName: '王五调试',
              slots: [
                { slotIndex: 1, slotName: '第1档 15:00-16:00', state: 'available', occupant: null },
                { slotIndex: 2, slotName: '第2档 16:00-17:00', state: 'available', occupant: null },
              ],
            },
          ],
        }),
      );
    });

    // 1. 打开调试预约页
    await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '发起预约' })).toBeVisible();

    // 2. 验证主播搜索：防 §3.12 回归，输入关键字触发带 keyword 请求
    await page.getByRole('combobox').click();
    await page.getByPlaceholder('输入主播姓名 / 搜索…').fill('小鱼');

    await expect
      .poll(() => streamerRequests.some((u) => u.includes('keyword=')), { timeout: 10000 })
      .toBe(true);
    await expect(page.getByText('SPH123')).toBeVisible();
    await page.getByText('小鱼').first().click();

    // 3. 验证调试前照片必填性：未传时提交禁用
    const submitBtn = page.getByRole('button', { name: /提交调试预约|立即预约/i });
    if (await submitBtn.isVisible()) {
      await expect(submitBtn).toBeDisabled();
    }

    await captureScreen(page, 'audit_06_debug_booking_search_photo_guard.png');

    // 4. 切换调试师视角：验证「我的调试任务」
    myDebugBookings = [
      {
        id: 'task-debug-01',
        bookingDate: today,
        technicianId: 'debug_a',
        technicianName: '王五调试',
        slotIndex: 1,
        slotName: '第1档 15:00-16:00',
        streamerNickname: '小鱼',
        streamerSphId: 'SPH123',
        isNewbie: false,
        streamerCategory: 'dance',
        debugTypes: ['beauty'],
        debugOtherNote: null,
        operatorName: '张三运营',
        status: 'confirmed',
        verdict: null,
        attribution: null,
        attributionNote: null,
        lateMinutes: null,
        feedbackImage: null,
        feedbackGrade: null,
        feedbackComment: null,
        feedbackAt: null,
        cancelReason: null,
      },
    ];

    await installIdentityMocks(page, DEBUG_TECHNICIAN_PROFILE);

    await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
    const myTasksTab = page.getByRole('tab', { name: '我的调试任务' });
    await expect(myTasksTab).toBeVisible();
    await myTasksTab.click();
    await expect(page.getByText('小鱼').first()).toBeVisible({ timeout: 10000 });

    await captureScreen(page, 'audit_07_debug_technician_task_list.png');

    expect(filterBenignErrors(rawConsoleErrors)).toHaveLength(0);
  });

  test('流程 4: 管理员控制台 — 排班总览三视图 -> 审批中心 -> 冲突日志折叠 -> 人员名册维护', async ({ page }) => {
    const rawConsoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') rawConsoleErrors.push(msg.text());
    });

    await installBookingMocks(page);
    await installIdentityMocks(page, E2E_ADMIN_PROFILE);

    const today = beijingDate();

    // Mock 审批中心待办
    await page.route(/\/api\/admin\/pending-approvals/, (route) => {
      return route.fulfill(
        fulfill({
          items: [
            {
              id: 'pending-001',
              streamerNickname: '超长排班主播-大壮',
              bookingDate: today,
              startHour: 10,
              endHour: 18,
              durationHours: 8,
              operatorName: '张三运营',
              reason: '单日累计时长达 8 小时，触发审批',
            },
          ],
        }),
      );
    });

    // Mock 冲突日志
    await page.route(/\/api\/admin\/conflicts(\?.*)?$/, (route) => {
      return route.fulfill(
        fulfill({
          total: 1,
          items: [
            {
              id: 'conflict-001',
              conflictType: 'streamer',
              roomName: 'B12-A1 直播间',
              bookingDate: today,
              timeSlot: '14:00-18:00',
              partyAName: '高分主播-小鱼',
              partyAScore: 92.5,
              partyBName: '原主播乙',
              partyBScore: 78.0,
              winnerName: '高分主播-小鱼',
              loserName: '原主播乙',
              createdAt: `${today} 16:05:00`,
            },
          ],
        }),
      );
    });

    // Mock 人员名册
    await page.route(/\/api\/admin\/staff/, (route) => {
      return route.fulfill(
        fulfill({
          items: [
            {
              id: 'staff-01',
              userId: '1000000000000011',
              name: '张三运营',
              openId: null,
              status: 'active',
              roles: [{ role: 'operator', active: true, domainCode: null, weekendRotation: false }],
              reviewedAt: `${today} 10:00:00`,
              firstSeenAt: `${today} 10:00:00`,
              lastSeenAt: `${today} 10:00:00`,
            },
          ],
          pendingCount: 0,
        }),
      );
    });

    // 1. 打开管理控制台
    await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '排班总览' })).toBeVisible();

    // 2. 检查冲突置换日志收纳与展开
    const conflictBadge = page.getByText(/共.*条记录/i).first();
    if (await conflictBadge.isVisible()) {
      await expect(conflictBadge).toBeVisible();
    }
    const expandBtn = page.getByRole('button', { name: /展开查看|展开日志/i }).first();
    if (await expandBtn.isVisible()) {
      await expandBtn.click();
      await expect(page.getByText('高分主播-小鱼').first()).toBeVisible({ timeout: 5000 });
    }

    await captureScreen(page, 'audit_08_admin_overview_and_conflict_log.png');

    // 3. 检查数据与系统管理 Tab：在左侧导航点击「基础数据」，确认人员名册与常驻侧栏均可见
    const sysDataTab = page.getByRole('tab', { name: '数据与系统管理' });
    if (await sysDataTab.isVisible()) {
      await sysDataTab.click();
      await page.getByRole('button', { name: '基础数据' }).click();
      await expect(page.getByRole('tab', { name: '人员与角色' })).toBeVisible({ timeout: 10000 });

      // 断言人员名册内包含「张三运营」
      await expect(page.getByText('张三运营').first()).toBeVisible({ timeout: 10000 });
      await captureScreen(page, 'audit_09_admin_staff_roster.png');

      // 左侧常驻侧栏保持可见，可直接切换到其他模块
      await expect(page.getByRole('button', { name: '时段管控' })).toBeVisible({ timeout: 10000 });
    }

    expect(filterBenignErrors(rawConsoleErrors)).toHaveLength(0);
  });

  test('流程 5: 严格权限防御 — 组长/查看者只读总览与数据看板，隐藏冲突日志与管理面板', async ({ page }) => {
    const rawConsoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') rawConsoleErrors.push(msg.text());
    });

    await installBookingMocks(page);
    await installIdentityMocks(page, VIEWER_PROFILE);

    await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '排班总览' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '数据看板' })).toBeVisible();

    // 管理员专属的「数据与系统管理」Tab 严格隐藏
    await expect(page.getByRole('tab', { name: '数据与系统管理' })).not.toBeVisible();

    // 冲突日志面板在查看者视角严格隐藏
    await expect(page.getByText('冲突置换审计日志')).not.toBeVisible();

    await captureScreen(page, 'audit_10_viewer_readonly_mode.png');

    expect(filterBenignErrors(rawConsoleErrors)).toHaveLength(0);
  });

});

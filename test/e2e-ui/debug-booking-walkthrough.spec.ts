import { expect, test } from '@playwright/test';
import { beijingDate, fulfill, installBookingMocks, installIdentityMocks } from './support/mock-backend';

/**
 * 目标日期取**当天**：预约窗口只开本周（下周要等本周五 16:00），
 * 用下周日期会让「提交预约」按钮被判为超窗而禁用，用例会卡在 click 上永远等不到可点。
 * 档期数据本来就是 mock 的，日期取哪天都能走完整条链路。
 */
const TARGET_DATE = beijingDate();

/**
 * 调试预约浏览器走查（工单 16），形式与 `makeup-mobile-and-feedback.spec.ts` 一致。
 *
 * ⚠️ 这条走查跑在 **mock 后端**上（`E2E_MODE=mock`，webServer 只起 Vite、所有 /api 被拦截）。
 * 因此它验证的是**前端接线**：页面能渲染、守卫与禁用态正确、请求形状与触发时机正确、
 * 反向路径不发起创建。**不验证**服务端业务规则——那些由 `test/unit/` 的主缝用例覆盖，
 * 两边的分工与仓库既有做法一致。
 */

const OPERATOR_PROFILE = {
  userId: 'u-operator',
  name: '赵一',
  roles: ['operator'],
  permissions: ['debug_booking.create'],
};

const TECHNICIAN_PROFILE = {
  userId: 'u-tech',
  name: '调试师甲',
  roles: ['debug_technician'],
  permissions: ['schedule.read', 'debug_booking.confirm'],
};

const ADMIN_PROFILE = {
  userId: 'u-admin',
  name: '管理员',
  roles: ['admin'],
  permissions: ['schedule.admin'],
};

/** 档期视图：一名在岗调试师 × 两档（一档可约、一档已占），足以驱动网格与禁用态 */
function scheduleBody(date: string) {
  return {
    date,
    serving: true,
    technicians: [
      {
        technicianId: 'debug_a',
        technicianName: '调试师甲',
        slots: [
          {
            slotIndex: 1,
            slotName: '第1档 15:00-16:00',
            state: 'available',
            occupant: null,
          },
          {
            slotIndex: 2,
            slotName: '第2档 16:00-17:00',
            state: 'booked',
            occupant: {
              id: 'bk-occupied',
              streamerNickname: '已被约主播',
              operatorName: '李四',
              isNewbie: false,
            },
          },
        ],
      },
    ],
  };
}

/**
 * 档期板视图（工单 06）：一名调试师 × 九档，四态各至少一格，
 * 驱动「排班总览 → 调试」页签的网格渲染与强制取消接线断言。
 */
function adminScheduleBody(date: string) {
  return {
    date,
    serving: true,
    technicians: [
      {
        technicianId: 'debug_a',
        technicianName: '调试师甲',
        slots: [
          {
            slotIndex: 1,
            slotName: '第1档 15:00-16:00',
            state: 'booked',
            occupant: {
              id: 'bk-occupied',
              streamerNickname: '已被约主播',
              operatorName: '李四',
              isNewbie: false,
              beforeImage: 'https://example.com/e2e-before.png',
              onsiteImage: null,
              feedbackImage: null,
              verdict: null,
              feedbackGrade: null,
            },
          },
          { slotIndex: 2, slotName: '第2档 16:00-17:00', state: 'suspended', occupant: null },
          { slotIndex: 3, slotName: '第3档 17:00-18:00', state: 'past', occupant: null },
          { slotIndex: 4, slotName: '第4档 18:00-19:00', state: 'available', occupant: null },
          { slotIndex: 5, slotName: '第5档 19:00-20:00', state: 'available', occupant: null },
          { slotIndex: 6, slotName: '第6档 20:00-21:00', state: 'available', occupant: null },
          { slotIndex: 7, slotName: '第7档 21:00-22:00', state: 'available', occupant: null },
          { slotIndex: 8, slotName: '第8档 22:00-23:00', state: 'available', occupant: null },
          { slotIndex: 9, slotName: '第9档 23:00-24:00', state: 'available', occupant: null },
        ],
      },
    ],
  };
}

/** 装好调试预约相关的全部 mock（在 installBookingMocks 之后注册，后者会被覆盖） */
async function installDebugMocks(
  page: import('@playwright/test').Page,
  options: {
    profile?: Record<string, unknown>;
    eligible?: boolean;
    isNewbie?: boolean;
    mineItems?: unknown[];
    /** 非空时覆盖档期视图（GET ?date=）的返回体 */
    scheduleOverride?: Record<string, unknown>;
  } = {},
) {
  const created: string[] = [];

  // 用户身份注入（两条通道都要）：
  // 1) 沙箱 dev 里 isSparkRuntime() 为 false，useCurrentUserProfile 读的是 window._userInfo
  //    （integrations/getCurrentUserProfile），不注入则 user_id 为空，/api/me/profile 查询
  //    被 enabled 关闭、角色降级为游客，管理员视图不可见。
  // 2) spark runtime（发布环境）下 effect 改走鉴权端点覆写，route 拦截兼容该形态：
  //    响应形状按 SDK：result.data.user_info（name 取 language_code=2052 的中文项）
  const activeProfile = (options.profile ?? OPERATOR_PROFILE) as {
    userId: string;
    name: string;
  };
  await page.addInitScript((info) => {
    (window as unknown as { _userInfo: unknown })._userInfo = info;
  }, { user_id: activeProfile.userId, name: activeProfile.name, avatar: '' });
  await page.route('**/account/login/user', (route) =>
    route.fulfill(
      fulfill({
        user_info: {
          user_id: activeProfile.userId,
          name: [{ language_code: 2052, text: activeProfile.name }],
          email: 'e2e@test.local',
          avatar: { image: { large: '' } },
        },
      }),
    ),
  );

  await page.route('**/api/me/profile', (route) =>
    route.fulfill(fulfill(options.profile ?? OPERATOR_PROFILE)),
  );
  await page.route('**/api/auth/me', (route) =>
    route.fulfill(
      fulfill({
        authenticated: true,
        user: {
          user_id: activeProfile.userId,
          name: activeProfile.name,
          email: 'e2e@test.local',
          avatar: '',
        },
      }),
    ),
  );

  const eligibilityMessage = options.eligible
    ? '满足调试资格，可继续预约'
    : '请先预约对应时段的直播间（调试需在该主播对应时段内存在直播间预约）';

  await page.route(/\/api\/debug-bookings\/eligibility/, (route) =>
    route.fulfill(
      fulfill({
        eligible: options.eligible ?? false,
        message: eligibilityMessage,
        liveBookingId: options.eligible ? 'live-1' : null,
      }),
    ),
  );

  await page.route(/\/api\/debug-bookings\/match-preview/, (route) =>
    route.fulfill(
      fulfill({
        candidates: options.eligible
          ? [{ id: 'live-1', bookingDate: TARGET_DATE, startHour: 15, endHour: 17, roomName: 'B13-B1' }]
          : [],
        onlineStreamer: false,
        distanceMinutes: null,
        offline: true,
        occupancy: null,
        message: eligibilityMessage,
        eligible: options.eligible ?? false,
        liveBookingId: options.eligible ? 'live-1' : null,
      }),
    ),
  );

  await page.route(/\/api\/debug-bookings\/newbie-check/, (route) =>
    route.fulfill(
      fulfill({
        isNewbie: options.isNewbie ?? false,
        message: options.isNewbie
          ? '该主播为新人主播，可选择「新人主播」人群'
          : '「新人主播」人群仅对试播新人开放',
      }),
    ),
  );

  await page.route(/\/api\/debug-bookings\/feedback-hold/, (route) =>
    route.fulfill(fulfill({ held: false, gapCount: 0, message: '反馈齐全，预约资格正常' })),
  );

  await page.route(/\/api\/debug-bans\/mine/, (route) =>
    route.fulfill(
      fulfill({
        strikeCount: 0,
        nextThreshold: 2,
        remainingToNext: 2,
        activeBan: null,
        items: [],
      }),
    ),
  );

  await page.route(/\/api\/debug-bookings\/mine/, (route) =>
    route.fulfill(fulfill({ items: options.mineItems ?? [] })),
  );

  // 主播搜索请求留痕：用于钉住「onSearch 已接线」。
  // 该 bug 曾连修三次，根因正是 onSearch 未被调用导致 keyword 永远不发出去——
  // 只断言「下拉渲染了什么」抓不到它，必须断言**请求本身**。
  const streamerRequests: string[] = [];
  await page.route(/\/api\/streamers/, (route) => {
    streamerRequests.push(route.request().url());
    return route.fulfill(fulfill({ items: [{ nickname: '小鱼', sphId: 'SPH123' }] }));
  });

  // 档期视图是 GET ?date=；创建是 POST 同一路径——分开用正则，避免误拦
  await page.route(/\/api\/debug-bookings(\?|$)/, async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      created.push(req.postData() ?? '');
      return route.fulfill(fulfill({ id: 'bk-new', status: 'confirmed', message: '预约成功' }));
    }
    const date = new URL(req.url()).searchParams.get('date') ?? '';
    return route.fulfill(fulfill(options.scheduleOverride ?? scheduleBody(date)));
  });

  // 管理员强制取消（档期板点已占用格触发）
  const cancelRequests: string[] = [];
  await page.route(/\/api\/debug-bookings\/[^/]+\/cancel/, (route) => {
    if (route.request().method() === 'PATCH') {
      cancelRequests.push(route.request().url());
      return route.fulfill(fulfill({ message: '已取消' }));
    }
    return route.continue();
  });

  return { created, cancelRequests, streamerRequests };
}

/**
 * 打开日期控件并选中目标日。
 *
 * ⚠️ `#debug-date` 是 DateField 渲染的**按钮 + 日历弹层**，不是原生日期输入框
 * （`fcfcbf0` 起如此；此前用 `fill()` 的写法会让整卷挂在
 * 「Element is not an <input>…」上）。因此必须走「点按钮开面板 → 点日历格子」。
 */
async function pickDate(page: import('@playwright/test').Page, date: string) {
  const trigger = page.locator('#debug-date');
  await trigger.click();

  // 用可访问名定位，**不能锚定行首**：react-day-picker 生成的标签形如
  // 「2026年9月15日 星期二」，但"当天"那条带前缀「Today, 」、"选中"那条带后缀「, selected」。
  // 也不能用日号文本定位：日历会渲染相邻月份的补位格子，同一个数字出现两次。
  const [year, month, day] = date.split('-').map(Number);
  await page
    .getByRole('button', { name: new RegExp(`${year}年${month}月${day}日`) })
    .click();

  // 目标日即默认已选中的「今天」；点它等于反选，值不变，但面板应正常关闭
  await expect(page.locator('[data-slot="popover-content"]')).toBeHidden();
  await expect(trigger).toHaveText(date);
}

/** 打开发起页并把表单填到"可以提交"的状态 */
async function fillCreateForm(
  page: import('@playwright/test').Page,
  date: string,
) {
  await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('tab', { name: '发起预约' })).toBeVisible();

  await pickDate(page, date);

  // 主播：打开组合框输入即昵称（新人可手填，不强制匹配系统内主播）
  await page.getByRole('combobox').click();
  await page.getByPlaceholder('输入主播姓名 / 搜索…').fill('小鱼');
  await page.keyboard.press('Escape');

  // 选可约的那一档
  await page.getByRole('button', { name: /第1档 15:00-16:00/ }).click();
  await page.getByRole('button', { name: '美颜', exact: true }).click();
}

test.describe('调试预约走查', () => {
  // Vite 冷启动（首次依赖预构建）会让文件内第一个 goto 超过默认 60s，
  // 这是环境预热问题而非功能问题，因此把本文件的超时放宽。
  test.describe.configure({ timeout: 180_000 });

  test('反向路径：无对应时段直播预约时表内即给出拦截原因，且不放行、不发起创建', async ({ page }) => {
    await installBookingMocks(page);
    const { created } = await installDebugMocks(page, { eligible: false });

    await fillCreateForm(page, TARGET_DATE);

    // 表单内联提示即可见（不必点提交）——与点击后的 toast 是同一句话
    await expect(
      page.getByText('请先预约对应时段的直播间', { exact: false }).first(),
    ).toBeVisible();
    // 提交按钮不放行（资格不成立，且调试前照片必填尚未满足），因此不可能发起创建
    await expect(page.getByRole('button', { name: '提交预约' })).toBeDisabled();
    expect(created).toHaveLength(0);
  });

  test('调试前照片必填：未上传时提交按钮禁用，资格成立也不放行且不发起创建', async ({ page }) => {
    await installBookingMocks(page);
    const { created } = await installDebugMocks(page, { eligible: true });

    await fillCreateForm(page, TARGET_DATE);

    // 控件接线：调试前照片的必填入口存在
    await expect(page.getByLabel('调试前照片（必填）')).toBeVisible();

    // 走查环境**无法完成真实上传**（上传走平台 SDK 直连存储，mock 层没有也不应伪造该通道），
    // 因此这里断言的是接线：资格已成立也不放行，且不发起创建。
    // 创建成功路径因此不再由走查卷覆盖，其请求形状改由服务端单测覆盖。
    await expect(page.getByRole('button', { name: '提交预约' })).toBeDisabled();
    expect(created).toHaveLength(0);
  });

  test('非新人时「新人主播」人群不可选，且给出原因', async ({ page }) => {
    await installBookingMocks(page);
    await installDebugMocks(page, { eligible: true, isNewbie: false });

    await fillCreateForm(page, TARGET_DATE);

    await expect(page.getByRole('button', { name: '新人主播' })).toBeDisabled();
    await expect(page.getByText('「新人主播」人群不可选')).toBeVisible();
  });

  test('档期网格区分已占档位：已占不可点且显示占用主播', async ({ page }) => {
    await installBookingMocks(page);
    await installDebugMocks(page, { eligible: true });

    await fillCreateForm(page, TARGET_DATE);

    const booked = page.getByRole('button', { name: /第2档 16:00-17:00/ });
    await expect(booked).toBeDisabled();
    await expect(booked).toContainText('已被约主播');
  });

  test('主播搜索：输入关键词后发出带 keyword 的服务端搜索并渲染结果（防 §3.12 回归）', async ({
    page,
  }) => {
    await installBookingMocks(page);
    const { streamerRequests } = await installDebugMocks(page, { eligible: true });

    await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '发起预约' })).toBeVisible();

    await page.getByRole('combobox').click();
    await page.getByPlaceholder('输入主播姓名 / 搜索…').fill('小鱼');

    // 核心断言：确实发出了**带 keyword** 的请求。
    // 回归形态：onSearch 未接线时 keyword 恒空，只会有一个不带 keyword 的初始请求——
    // 那时下拉仍可能「看起来正常」（本地过滤前 200 条），所以必须断请求而不是断渲染。
    await expect
      .poll(() => streamerRequests.some((u) => u.includes('keyword=')), { timeout: 10_000 })
      .toBe(true);

    // 服务端返回项渲染进下拉（SphID 只在结果条目里出现，用它定位可避免与输入框中的昵称混淆）
    await expect(page.getByText('SPH123')).toBeVisible();
  });

  test('调试档期板：四态渲染、点已占用格弹详情对话框（含判定徽章与三图），强制取消原因必填（工单 06）', async ({ page }) => {
    await installBookingMocks(page);
    const { cancelRequests } = await installDebugMocks(page, {
      profile: ADMIN_PROFILE,
      scheduleOverride: adminScheduleBody(TARGET_DATE),
    });

    await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });

    // 视图切换里能看到「调试」页签（管理员门控）并切入
    await page.getByRole('button', { name: '调试', exact: true }).click();
    await expect(page.getByText('调试档期（调试师 × 九档）')).toBeVisible();
    await expect(page.getByText('调试师甲')).toBeVisible();

    // 四态至少各一格可辨识（断 data-slot-state，不断颜色）
    await expect(page.locator('[data-slot-state="booked"]')).toHaveCount(1);
    await expect(page.locator('[data-slot-state="suspended"]')).toHaveCount(1);
    await expect(page.locator('[data-slot-state="past"]')).toHaveCount(1);
    await expect(page.locator('[data-slot-state="available"]')).toHaveCount(6);

    // 已占用格显示主播昵称与预约运营；点开详情对话框（含判定徽章与三图占位）
    const bookedCell = page.locator('[data-slot-state="booked"]');
    await expect(bookedCell).toContainText('已被约主播');
    await expect(bookedCell).toContainText('运营 李四');
    await bookedCell.click();
    await expect(page.getByText('调试档期详情')).toBeVisible();
    await expect(page.getByText('待确认')).toBeVisible();
    await expect(page.getByText('调试前')).toBeVisible();
    await expect(page.getByText('现场（打卡）')).toBeVisible();

    // 详情弹窗内的次级按钮进入强制取消：原因为空时提交禁用
    await page.getByRole('button', { name: '强制取消', exact: true }).click();
    await expect(page.getByRole('button', { name: '确认强制取消' })).toBeDisabled();

    // 闭环：填原因后提交可用，点击发起 PATCH 取消请求
    await page.locator('#force-cancel-reason').fill('[API_TEST] 走查取消');
    await expect(page.getByRole('button', { name: '确认强制取消' })).toBeEnabled();
    await page.getByRole('button', { name: '确认强制取消' }).click();
    await expect.poll(() => cancelRequests.length).toBe(1);
  });

  test('非调试师角色看不到「我的调试任务」入口（正面已由下一条用例覆盖）', async ({ page }) => {
    await installBookingMocks(page);
    await installDebugMocks(page, { eligible: true });

    await fillCreateForm(page, TARGET_DATE);

    await expect(page.getByRole('tab', { name: '我的调试任务' })).toHaveCount(0);
  });

  test('调试师登录后只见「我的调试任务」，档期未结束时确认按钮禁用', async ({ page }) => {
    await installBookingMocks(page);
    await installDebugMocks(page, {
      profile: TECHNICIAN_PROFILE,
      mineItems: [
        {
          id: 'bk-future',
          bookingDate: '2099-01-01',
          technicianId: 'debug_a',
          technicianName: '调试师甲',
          slotIndex: 1,
          slotName: '第1档 15:00-16:00',
          streamerNickname: '小鱼',
          streamerSphId: 'SPH123',
          isNewbie: false,
          streamerCategory: 'dance',
          debugTypes: ['beauty'],
          debugOtherNote: null,
          operatorName: '赵一',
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
      ],
    });

    await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });

    // 只看到任务台：既没有「发起预约」，也没有「我的调试预约」（默认先停在「我的排班」，切到「我的调试任务」验证）
    const myTasksTab = page.getByRole('tab', { name: '我的调试任务' });
    await expect(myTasksTab).toBeVisible();
    await expect(page.getByRole('tab', { name: '发起预约' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '我的调试预约' })).toHaveCount(0);
    await myTasksTab.click();

    // 档期未结束 → 不允许确认（与服务端"档期结束后才能确认"一致）
    await expect(page.getByRole('button', { name: '确认结果' })).toBeDisabled();
  });

  test('匹配预览单一权威驱动候选直播间选择（#3）：选主播与档期后展示多个候选房间卡片并必选其一', async ({
    page,
  }) => {
    await installBookingMocks(page);
    await installDebugMocks(page);
    const streamerUrls: string[] = [];
    await page.route(/\/api\/streamers/, (route) => {
      streamerUrls.push(route.request().url());
      return route.fulfill(
        fulfill({
          items: [
            { nickname: '小鱼', sphId: 'SPH123' },
            { nickname: '小海', sphId: 'SPH456' },
          ],
        }),
      );
    });
    await page.route(/\/api\/debug-bookings\/match-preview/, (route) =>
      route.fulfill(
        fulfill({
          candidates: [
            { id: 'live-1', bookingDate: TARGET_DATE, startHour: 14, endHour: 16, roomName: 'B13-B1' },
            { id: 'live-2', bookingDate: TARGET_DATE, startHour: 15, endHour: 16, roomName: 'B13-B2' },
          ],
          onlineStreamer: false,
          distanceMinutes: 0,
          offline: true,
          occupancy: null,
          message: '已匹配 2 条同时段直播间预约',
          eligible: true,
          liveBookingId: 'live-1',
        }),
      ),
    );

    await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '发起预约' })).toBeVisible();
    await pickDate(page, TARGET_DATE);

    await page.getByRole('combobox').click();
    await page.getByPlaceholder('输入主播姓名 / 搜索…').fill('小');
    await page.getByRole('option', { name: /小鱼/ }).click();

    await expect(page.getByText('本次调试的直播间')).toBeVisible();
    await expect(
      page.getByText('请先选择调试档期，系统会带出该时段主播所在的直播间。'),
    ).toBeVisible();

    // 选档期后由服务端 match-preview.candidates 驱动多候选房间选择
    await page.getByRole('button', { name: /第1档 15:00-16:00/ }).click();
    await expect(
      page.getByText('该档期有 2 个直播间预约，请选择本次调试去哪一个'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /B13-B1/ })).toBeVisible();
    await page.getByRole('button', { name: /B13-B2/ }).click();
    expect(streamerUrls.some((u) => u.includes('date='))).toBe(false);
  });
});

/**
 * 关于「当前用户」是怎么被造出来的
 *
 * 工具包的 `useCurrentUserProfile()` 读的是平台注入的全局 `window._userInfo`
 * （`integrations/getCurrentUserProfile`），**不经过任何 HTTP 端点**；
 * spark runtime 下另有一条鉴权端点路径。因此**两条通道都要 mock**：
 *
 * - **身份**（`window._userInfo` 与 `** /account/login/user`）决定 `user_id` 是否非空，
 *   而 `useMyUserProfile` 的 `enabled` 依赖它——不注入则 profile 查询根本不发；
 * - **角色**只来自 `** /api/me/profile`。
 *
 * ⚠️ 本地按姓名推断角色的兜底（原 `client/src/utils/user-profile-fallback.ts` 的
 * `buildFallbackRoles`）**已删除**（决策见 `docs/adr/0009-roles-bind-to-immutable-user-id.md`）：
 * 它会同时漏掉页面新加的人、并给已停用的人保留入口。「角色缺失」现在只有一种表现——
 * 页面里角色为空、右上角「游客」、所有按角色渲染的入口消失，**没有任何按姓名的补救**。
 * 因此本文件的用例必须显式 mock profile，不能依赖任何隐式推断。
 *
 * `installDebugMocks` 内建了上述两条通道的注入（按 `options.profile` 派生），
 * 调试师视角与管理端档期板两条用例都基于它。
 *
 * 边界不变：这条走查验证的是**前端接线**（角色 → 入口可见性、禁用态、请求形状与时机），
 * 角色事实源在服务端（`resolveUserRoles`），由 `test/unit/` 覆盖。
 */

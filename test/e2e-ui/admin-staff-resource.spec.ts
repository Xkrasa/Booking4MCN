import { test, expect, type Page } from '@playwright/test';
import { fulfill, installBookingMocks, installIdentityMocks } from './support/mock-backend';

/**
 * §9.4 人员名册与排班资源的管理端走查卷。
 *
 * 覆盖此前从未走查过的两个最高风险面：
 * - 停用确认弹窗的**后果文案**（调试师释放未来预约 / 房间从网格消失的 RESOURCE_DISABLE_WARNING），
 *   这是「先停角色、后清预约」与「不删除只停用」两条设计意图的唯一可见证据；
 * - `@dnd-kit` 拖拽排序（本仓首次使用），断言 PUT order 的 orderedIds 真的反转——
 *   只断言「能拖」不够，必须断言新顺序。
 *
 * 断言均为行为级（请求体 + 关键文案），不锁像素。
 */

const STAFF_ITEMS = [
  {
    id: 'staff-debug-1',
    userId: '9000000000000001',
    name: '张三调试',
    openId: null,
    status: 'active',
    roles: [
      { role: 'debug_technician', active: true, domainCode: 'debug_a', weekendRotation: true },
    ],
    reviewedAt: '2026-09-01T00:00:00.000Z',
    firstSeenAt: '2026-09-01T00:00:00.000Z',
    lastSeenAt: '2026-10-01T00:00:00.000Z',
  },
  {
    id: 'staff-pending-1',
    userId: '9000000000000002',
    name: '李四运营',
    openId: null,
    status: 'active',
    roles: [{ role: 'operator', active: true, domainCode: null, weekendRotation: false }],
    reviewedAt: null,
    firstSeenAt: '2026-10-01T00:00:00.000Z',
    lastSeenAt: '2026-10-02T00:00:00.000Z',
  },
];

const LIVE_ROOMS = [
  { kind: 'live', id: 'room-a', name: '直播间A', floor: '3F', sortOrder: 0, active: true },
  { kind: 'live', id: 'room-b', name: '直播间B', floor: '5F', sortOrder: 1, active: true },
];
const MAKEUP_ROOMS = [
  { kind: 'makeup', id: 'mk-a', name: '化妆间A', floor: null, sortOrder: 0, active: true },
];

async function openBaseData(page: Page) {
  await installIdentityMocks(page); // 注入 user_id 与 admin 角色——缺它角色降级为游客，「数据与系统管理」tab 静默消失
  await installBookingMocks(page);

  // 列表 mock 必须在 installBookingMocks **之后**注册：Playwright 后注册的路由先匹配，
  // 否则会被 installBookingMocks 的 `/api/` 兑底（返回空 items）拦截，列表恒为空。
  await page.route('**/api/admin/staff', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill(fulfill({ items: STAFF_ITEMS, pendingCount: 1 }));
    }
    return route.fallback();
  });
  await page.route('**/api/admin/resources', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill(fulfill({ liveRooms: LIVE_ROOMS, makeupRooms: MAKEUP_ROOMS }));
    }
    return route.fallback();
  });

  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: '数据与系统管理' }).click();
  await page.getByRole('button', { name: '基础数据' }).click();
  await expect(page.getByRole('tab', { name: '人员与角色' })).toBeVisible({
    timeout: 10000,
  });
}

test.describe('人员与角色（StaffPanel）', () => {
  test('停用调试师：确认弹窗给出「释放未来调试预约」后果，确认后 PATCH status=disabled', async ({
    page,
  }) => {
    await openBaseData(page);

    const statusReq = page.waitForRequest(
      (req) => req.url().includes('/api/admin/staff/staff-debug-1/status') && req.method() === 'PATCH',
      { timeout: 10000 },
    );
    await page.route('**/api/admin/staff/staff-debug-1/status', (route) =>
      route.fulfill(fulfill({ success: true, message: '已停用，释放未来预约 2 条' })),
    );

    await page.getByRole('button', { name: '停用', exact: true }).first().click();

    // 弹窗：标题点名 + 调试师专属后果（设计意图的可见证据）
    await expect(page.getByRole('heading', { name: '停用「张三调试」？' })).toBeVisible();
    await expect(page.getByText('释放他名下未来的调试预约')).toBeVisible();

    await page.getByRole('button', { name: '确认停用' }).click();
    const req = await statusReq;
    expect(req.postDataJSON()).toMatchObject({ status: 'disabled' });
  });

  test('待分配人员显示「待分配」chip 与「确认已处理」，点击后 POST review', async ({ page }) => {
    await openBaseData(page);

    await expect(page.getByText('待分配', { exact: true })).toBeVisible();

    const reviewReq = page.waitForRequest(
      (req) => req.url().includes('/api/admin/staff/staff-pending-1/review') && req.method() === 'POST',
      { timeout: 10000 },
    );
    await page.route('**/api/admin/staff/staff-pending-1/review', (route) =>
      route.fulfill(fulfill({ success: true, message: '已标记为已处理' })),
    );

    await page.getByRole('button', { name: '确认已处理' }).click();
    expect((await reviewReq).method()).toBe('POST');
  });

  test('角色切换：点击角色按钮后 PUT roles 携带 role 与取反的 active', async ({ page }) => {
    await openBaseData(page);

    const roleReq = page.waitForRequest(
      (req) => req.url().includes('/api/admin/staff/staff-pending-1/roles') && req.method() === 'PUT',
      { timeout: 10000 },
    );
    await page.route('**/api/admin/staff/staff-pending-1/roles', (route) =>
      route.fulfill(fulfill({ success: true, message: '角色已更新' })),
    );

    // 李四运营当前只有 operator；点他卡片里的「调试师」= 授予该角色（active: true）。
    // 全页两个「调试师」按钮（张三已是调试师在前、李四在后），nth(1) 是李四的；
    // 不能用 div:has(李四运营) 作卡片作用域——它会匹配到最外层容器而点错人。
    await page.getByRole('button', { name: '调试师', exact: true }).nth(1).click();
    const req = await roleReq;
    expect(req.postDataJSON()).toMatchObject({ role: 'debug_technician', active: true });
  });
});

test.describe('排班资源（ResourcePanel）', () => {
  test('停用房间：弹窗含 RESOURCE_DISABLE_WARNING 全文要点，确认后 PATCH active=false', async ({
    page,
  }) => {
    await openBaseData(page);
    await page.getByRole('tab', { name: '排班资源' }).click();

    const activeReq = page.waitForRequest(
      (req) => req.url().includes('/api/admin/resources/active') && req.method() === 'PATCH',
      { timeout: 10000 },
    );
    await page.route('**/api/admin/resources/active', (route) =>
      route.fulfill(fulfill({ success: true, message: '已停用' })),
    );

    await page.getByRole('button', { name: '停用', exact: true }).first().click();

    await expect(page.getByRole('heading', { name: '停用「直播间A」？' })).toBeVisible();
    // 警告文案不能被简化成「确认停用？」——锁其关键句（弹窗作用域，顶部说明也含此句）
    await expect(page.getByRole('dialog').getByText('不再出现在排班网格与下拉中')).toBeVisible();

    await page.getByRole('button', { name: '确认停用' }).click();
    const req = await activeReq;
    expect(req.postDataJSON()).toMatchObject({ kind: 'live', id: 'room-a', active: false });
  });

  test('拖拽排序：把直播间A拖到直播间B之后，PUT order 的 orderedIds 反转', async ({ page }) => {
    await openBaseData(page);
    await page.getByRole('tab', { name: '排班资源' }).click();

    const orderReq = page.waitForRequest(
      (req) => req.url().includes('/api/admin/resources/order') && req.method() === 'PUT',
      { timeout: 15000 },
    );
    await page.route('**/api/admin/resources/order', (route) =>
      route.fulfill(fulfill({ success: true, message: '排序已保存' })),
    );

    const handle = page.getByRole('button', { name: '拖拽排序' }).first();
    await expect(handle).toBeVisible();
    const box = await handle.boundingBox();
    if (!box) throw new Error('拖拽手柄不可见');

    // dnd-kit PointerSensor：pointerdown → 多步 pointermove（越过激活距离）→ pointerup
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 80, { steps: 16 });
    await page.mouse.up();

    const req = await orderReq;
    expect(req.postDataJSON()).toMatchObject({ kind: 'live', orderedIds: ['room-b', 'room-a'] });
  });

  test('新增直播间：提交体含 name 与 floor', async ({ page }) => {
    await openBaseData(page);
    await page.getByRole('tab', { name: '排班资源' }).click();

    const createReq = page.waitForRequest(
      (req) => req.url().includes('/api/admin/resources') && req.method() === 'POST',
      { timeout: 10000 },
    );
    await page.route('**/api/admin/resources', (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill(fulfill({ success: true, message: '已新增' }));
      }
      return route.fallback();
    });

    await page.getByPlaceholder('新直播间名称').fill('E2E 新直播间');
    await page.getByPlaceholder('如 12F').fill('8F');
    await page.getByRole('button', { name: '新增', exact: true }).first().click(); // first = 直播间区块（makeup 区块也有「新增」）

    const req = await createReq;
    expect(req.postDataJSON()).toMatchObject({ kind: 'live', name: 'E2E 新直播间', floor: '8F' });
  });
});

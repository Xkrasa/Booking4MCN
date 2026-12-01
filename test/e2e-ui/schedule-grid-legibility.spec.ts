import { test, expect, type Page } from '@playwright/test';
import {
  beijingDate,
  fulfill,
  installBookingMocks,
  installIdentityMocks,
} from './support/mock-backend';

/**
 * 排班网格的格子尺寸与文字可见性走查。
 *
 * 守的不变量只有两条，都是**外部可见行为**，与具体像素值/类名无关：
 *   1. 预约卡片的内容没有被裁掉（卡片带 `overflow-hidden`，内容超出即静默消失——
 *      2026-09-16 的溢出硬保护就是这么把单小时卡片底部的实播流水与操作按钮吃掉的）；
 *   2. 左侧「时段」列的时间文字没有溢出列宽（`table-fixed` 下列宽只认表头声明，
 *      改错地方不生效，文字就会压到第一天的排班上）。
 *
 * 夹具刻意同时包含：单小时预约（span=1，内容需求最大）、四小时预约（span>1）、
 * 以及若干没有任何预约的小时，三种形态一起量。
 */

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';
const LIVE_ROOM_ID = 'room-live-a';
const MAKEUP_ROOM_ID = 'room-makeup-a';

/** 1×1 透明 PNG：让妆造卡片的图片槽位有确定尺寸，不依赖外部图床 */
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

type ScheduleCellFixture = Record<string, unknown>;

function baseCell(overrides: ScheduleCellFixture): ScheduleCellFixture {
  return {
    bookingId: null,
    streamerNickname: null,
    operatorName: null,
    compositeScore: null,
    monthlyRevenue: null,
    status: null,
    ...overrides,
  };
}

/** 直播视图：09:00 单小时、10:00-14:00 四小时，其余小时为空 */
function streamerSchedule() {
  const single = baseCell({
    roomId: LIVE_ROOM_ID,
    bookingId: 'e2e-single-hour',
    streamerNickname: '单小时主播',
    operatorName: '赵一',
    operatorGroup: '直营事业部-一组',
    bookingType: 'trial',
    status: 'confirmed',
    streamerStatus: 'breach',
    startHour: 9,
    endHour: 10,
    actualRevenue: 1234,
    actualDuration: 1,
  });

  const multi = baseCell({
    roomId: LIVE_ROOM_ID,
    bookingId: 'e2e-multi-hour',
    streamerNickname: '长时段主播',
    operatorName: '钱二',
    operatorGroup: '直营事业部-二组',
    bookingType: 'streamer',
    status: 'confirmed',
    streamerStatus: 'normal',
    startHour: 10,
    endHour: 14,
    actualRevenue: 98765,
    actualDuration: 4,
  });

  const timeSlots = Array.from({ length: 24 }, (_, hour) => ({
    label: `${String(hour).padStart(2, '0')}:00`,
    bookings: hour === 9 ? [single] : hour >= 10 && hour < 14 ? [multi] : [],
  }));

  return { rooms: [{ id: LIVE_ROOM_ID, name: 'E2E 直播间' }], timeSlots };
}

/** 妆造视图：第 1 档放一条字段全满的预约（双图槽、关联主播、履约灯都亮） */
function makeupSchedule() {
  const labels = [
    '第1档 13:00-14:30',
    '第2档 14:40-16:10',
    '第3档 16:20-17:50',
    '第4档 18:30-20:00',
    '第5档 20:10-21:40',
  ];

  const booked = baseCell({
    roomId: MAKEUP_ROOM_ID,
    bookingId: 'e2e-makeup-slot-1',
    streamerNickname: '化妆间主播',
    operatorName: '赵一',
    operatorGroup: '直营事业部-一组',
    bookingType: 'trial',
    status: 'confirmed',
    streamerStatus: 'normal',
    associatedStreamer: '单小时主播',
    makeupEffectImage: TINY_PNG,
    onscreenImage: TINY_PNG,
  });

  return {
    rooms: [{ id: MAKEUP_ROOM_ID, name: 'E2E 化妆间' }],
    timeSlots: labels.map((label, idx) => ({ label, bookings: idx === 0 ? [booked] : [] })),
  };
}

/**
 * 身份与角色由 `installIdentityMocks` 注入——卡片上的编辑/删除按钮按 `isAdmin` 渲染，
 * 缺角色时按钮直接消失，本卷会把它误判成「被裁掉」。
 */
async function installIdentityAndScheduleMocks(page: Page) {
  await installBookingMocks(page);
  await installIdentityMocks(page);

  // 周范围排班查询：把格子 fixture 平铺进整周响应（dailySchedule 每天同形）
  await page.route(/\/api\/admin\/schedule\/weekly-range\?/, (route) => {
    const url = new URL(route.request().url());
    const type = url.searchParams.get('type');
    const body = type === 'makeup' ? makeupSchedule() : streamerSchedule();
    const startDate = url.searchParams.get('startDate') ?? beijingDate();
    const dates = Array.from({ length: 7 }, (_, i) =>
      new Date(new Date(`${startDate}T00:00:00Z`).getTime() + i * 86400000)
        .toISOString()
        .slice(0, 10),
    );
    const dailySchedule: Record<string, unknown> = {};
    for (const d of dates) dailySchedule[d] = body;
    return route.fulfill(
      fulfill({
        startDate,
        dates,
        dailySchedule,
        maintenanceByDate: {},
        degraded: { metrics: false, maintenance: false },
      }),
    );
  });

  // 房间下拉是独立端点：不 mock 就拿不到本用例造的那个房间，整张网格会空掉
  await page.route('**/api/admin/schedule/rooms*', (route) => {
    const type = new URL(route.request().url()).searchParams.get('type');
    const body = type === 'makeup' ? makeupSchedule() : streamerSchedule();
    return route.fulfill(fulfill({ rooms: body.rooms }));
  });
}

interface CardMetric {
  id: string;
  text: string;
  clientHeight: number;
  scrollHeight: number;
  /** > 0 即内容被裁（卡片带 overflow-hidden，超出部分不会显示） */
  clipped: number;
  /** 内容底边到卡片内边界的距离：正数=还有余量，负数=已溢出。仅用于诊断余量 */
  slack: number;
}

interface TimeCellMetric {
  text: string;
  /** > 0 即时间文字超出列的可视区域 */
  overflowLeft: number;
  overflowRight: number;
}

/** 量「内容有没有被裁」与「时间文字有没有溢出」，两者都用真实渲染几何，不用字号估算 */
async function measureGrid(page: Page): Promise<GridMeasurement> {
  return page.evaluate(() => {
    // 桌面端仅量 ScheduleBoard 的 div[data-booking-id]；MobileGroupList（article）在桌面端 hidden
    const cards = Array.from(document.querySelectorAll<HTMLElement>('div[data-booking-id]'));
    const cardMetrics = cards.map((el) => {
      // 注意：内容没溢出时 scrollHeight 会被夹到 clientHeight，所以它只能判"裁没裁"，
      // 量不出还剩多少空间；余量要另算内容底边与卡片内边界的距离。
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const innerBottom =
        box.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom);
      const children = Array.from(el.children);
      const contentBottom = children.length
        ? Math.max(...children.map((child) => child.getBoundingClientRect().bottom))
        : innerBottom;

      return {
        id: el.getAttribute('data-booking-id') ?? '',
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        clipped: el.scrollHeight - el.clientHeight,
        slack: Math.round(innerBottom - contentBottom),
      };
    });

    const timeCells = Array.from(
      document.querySelectorAll<HTMLElement>('tbody tr > td:first-child'),
    );
    const cellMetrics = timeCells.map((td) => {
      const range = document.createRange();
      range.selectNodeContents(td);
      const textRect = range.getBoundingClientRect();
      const box = td.getBoundingClientRect();
      const style = getComputedStyle(td);
      return {
        text: (td.textContent ?? '').trim(),
        overflowLeft: Math.round(box.left + parseFloat(style.paddingLeft) - textRect.left),
        overflowRight: Math.round(textRect.right - (box.right - parseFloat(style.paddingRight))),
      };
    });

    // 妆造卡片的中部是 `flex-1` 撑满、底部操作行被顶到底边，因此「卡片整体有没有溢出」
    // 检测不出行高不足——中部会被先压扁，图槽压到操作行上而卡片本身高度不变。
    // 这里直接量图槽底边到卡片最后一个子块顶边的距离：负数即被压住。
    const squeezeMetrics = Array.from(
      document.querySelectorAll<HTMLElement>('div[data-booking-id] [title^="点击上传/查看"]'),
    ).map((slot) => {
      const card = slot.closest<HTMLElement>('[data-booking-id]');
      const lastBlock = card?.lastElementChild as HTMLElement | null;
      const gap = lastBlock
        ? Math.round(lastBlock.getBoundingClientRect().top - slot.getBoundingClientRect().bottom)
        : 0;
      return { card: card?.getAttribute('data-booking-id') ?? '', slot: slot.title, gap };
    });

    return { cardMetrics, cellMetrics, squeezeMetrics };
  });
}

interface SqueezeMetric {
  card: string;
  slot: string;
  /** 图槽底边到卡片最后一个子块顶边的距离：负数即被压住 */
  gap: number;
}

interface GridMeasurement {
  cardMetrics: CardMetric[];
  cellMetrics: TimeCellMetric[];
  squeezeMetrics: SqueezeMetric[];
}

function assertNoClipping(
  { cardMetrics, cellMetrics, squeezeMetrics }: GridMeasurement,
  expectedCards: string[],
) {
  const seen = new Set(cardMetrics.map((m) => m.id));
  for (const id of expectedCards) {
    expect(seen, `网格里没有渲染出预约卡片 ${id}`).toContain(id);
  }

  // 余量诊断：行高是贴着"内容全部可见"的下限定出来的，留一行日志便于下次改动前知道还剩多少空间。
  // 顶部对齐的卡片（直播）才有"底部余白"；妆造卡片的中部会撑满，余白恒为 0，故按有无图槽排除。
  const stretchedCards = new Set(squeezeMetrics.map((m) => m.card));
  const topAlignedSlack = cardMetrics
    .filter((m) => !stretchedCards.has(m.id))
    .map((m) => m.slack);
  const parts: string[] = [];
  if (topAlignedSlack.length) parts.push(`卡片底部余白最小 ${Math.min(...topAlignedSlack)}px`);
  if (squeezeMetrics.length) {
    parts.push(`图槽距操作行最小 ${Math.min(...squeezeMetrics.map((m) => m.gap))}px`);
  }
  if (cellMetrics.length > 0) {
    parts.push(`时段列文字最宽超出 ${Math.max(...cellMetrics.map((m) => m.overflowRight))}px`);
  }
  console.log(`[grid-legibility] ${parts.join('；')}（共 ${cardMetrics.length} 张卡片）`);

  const clipped = cardMetrics.filter((m) => m.clipped > 1);
  expect(
    clipped,
    `以下卡片的内容被裁掉了（内容高度 > 可见高度）：${JSON.stringify(clipped)}`,
  ).toEqual([]);

  const overflowing = cellMetrics.filter((m) => m.overflowRight > 1 || m.overflowLeft > 1);
  expect(
    overflowing,
    `以下时段格的时间文字溢出了列宽：${JSON.stringify(overflowing)}`,
  ).toEqual([]);

  const squeezed = squeezeMetrics.filter((m) => m.gap < 0);
  expect(
    squeezed,
    `以下妆造图槽被下方操作行压住（卡片中部被挤扁，不调高看不出来）：${JSON.stringify(squeezed)}`,
  ).toEqual([]);
}

test.beforeEach(async ({ context }) => {
  await context.addCookies([
    { name: 'suda-csrf-token', value: csrfToken, domain: 'localhost', path: '/' },
  ]);
});

test('直播视图：单小时与长时段卡片内容不被裁，时段列不溢出', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installIdentityAndScheduleMocks(page);

  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('div[data-booking-id="e2e-single-hour"]').first()).toBeVisible({
    timeout: 30000,
  });

  const measurement = await measureGrid(page);
  assertNoClipping(measurement, ['e2e-single-hour', 'e2e-multi-hour']);

  // 单小时卡片上真正要能点到操作按钮（这是被 overflow-hidden 吃掉的那一块）
  const singleCard = page.locator('div[data-booking-id="e2e-single-hour"]').first();
  await expect(singleCard.getByRole('button', { name: '编辑排班' })).toBeVisible();
  await expect(singleCard.getByRole('button', { name: '删除排班' })).toBeVisible();

  // 实播流水整行也在卡片可见范围内，而不是被推到卡片下方
  await expect(singleCard.getByText('¥1,234')).toBeVisible();
});

test('妆造视图：档位卡片内容不被裁，时段列不溢出', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installIdentityAndScheduleMocks(page);

  await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('div[data-booking-id="e2e-makeup-slot-1"]').first()).toBeVisible({
    timeout: 30000,
  });

  const measurement = await measureGrid(page);
  assertNoClipping(measurement, ['e2e-makeup-slot-1']);

  const makeupCard = page.locator('div[data-booking-id="e2e-makeup-slot-1"]').first();
  await expect(makeupCard.getByText('妆造图')).toBeVisible();
  await expect(makeupCard.getByText('上镜图')).toBeVisible();
  await expect(makeupCard.getByText('反馈详情')).toBeVisible();
  await expect(
    makeupCard.getByRole('button', { name: '强制取消该化妆预约（释放档位）' }),
  ).toBeVisible();
});

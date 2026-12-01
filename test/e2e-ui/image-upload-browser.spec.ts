import { expect, test, type Page } from '@playwright/test';
import {
  E2E_ADMIN_PROFILE,
  fulfill,
  installBookingMocks,
  installIdentityMocks,
  type E2EProfile,
} from './support/mock-backend';

// 与 Jest 的真实图片夹具一致：1×1 PNG，验证浏览器 multipart 链路，不重复验证重编码。
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_FILE = {
  name: 'browser-upload.png',
  mimeType: 'image/png',
  buffer: Buffer.from(PNG_BASE64, 'base64'),
};

const DEBUG_CREATOR: E2EProfile = {
  ...E2E_ADMIN_PROFILE,
  permissions: [
    ...E2E_ADMIN_PROFILE.permissions,
    'debug_booking.create',
    'live_wall.read',
  ],
};

async function installAuthenticatedMocks(page: Page) {
  await installBookingMocks(page);
  await installIdentityMocks(page, DEBUG_CREATOR);
}

/** 妆造周排班只放一个真实卡片，驱动反馈弹窗与双图预览。 */
async function installMakeupSchedule(page: Page) {
  await page.route('**/api/admin/schedule/rooms*', (route) =>
    route.fulfill(fulfill({ rooms: [{ id: 'artist-1', name: '化妆间1' }] })),
  );
  await page.route(/\/api\/admin\/schedule\/weekly-range(?:\?.*)?$/, (route) => {
    const startDate =
      new URL(route.request().url()).searchParams.get('startDate') ?? '2026-11-30';
    const baseTime = new Date(`${startDate}T00:00:00Z`).getTime();
    const dates = Array.from({ length: 7 }, (_, index) =>
      new Date(baseTime + index * 86400000).toISOString().slice(0, 10),
    );
    const day = {
      rooms: [{ id: 'artist-1', name: '化妆间1' }],
      timeSlots: [
        {
          label: '第1档 13:00-14:30',
          bookings: [
            {
              bookingId: 'makeup-upload-1',
              roomId: 'artist-1',
              startHour: 13,
              endHour: 14.5,
              streamerNickname: '妆造运营',
              associatedStreamer: '上传验收主播',
              status: 'confirmed',
              bookingType: 'streamer',
              operatorName: '妆造运营',
              streamerStatus: 'normal',
              attendanceStatus: 'on_time',
              makeupEffectImage: '/api/files/makeup-existing.webp',
            },
          ],
        },
      ],
    };
    return route.fulfill(
      fulfill({
        startDate,
        dates,
        dailySchedule: Object.fromEntries(dates.map((date) => [date, day])),
        maintenanceByDate: {},
        degraded: { metrics: false, maintenance: false },
      }),
    );
  });
}

test.describe('Issue 09 · 本地图片上传与浏览器读取链路', () => {
  test('调试前照片：合法 PNG 经 multipart 上传后显示预览；服务端失败时保留表单并提示', async ({
    page,
  }) => {
    await installAuthenticatedMocks(page);
    await page.route(/\/api\/debug-bookings(?:\?.*)?$/, (route) =>
      route.fulfill(fulfill({ date: '2026-12-01', serving: true, technicians: [] })),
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

    let uploadAttempts = 0;
    const downloadRequests: string[] = [];
    await page.route('**/api/files/upload', async (route) => {
      uploadAttempts += 1;
      // 第二次才成功，前一次 400 应走服务端领域文案，而不是静默清空表单。
      if (uploadAttempts === 1) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'mock：图片内容无法识别' }),
        });
      }
      expect(route.request().headers()['content-type']).toContain('multipart/form-data');
      const body = route.request().postDataBuffer();
      expect(body).not.toBeNull();
      expect(body!.includes(Buffer.from('browser-upload.png'))).toBe(true);
      expect(body!.includes(Buffer.from(PNG_BASE64, 'base64'))).toBe(true);
      return route.fulfill(
        fulfill({
          id: 'debug-before.webp',
          filePath: 'debug-before.webp',
          bucketId: 'local',
          url: '/api/files/debug-before.webp',
        }),
      );
    });
    await page.route('**/api/files/debug-before.webp', async (route) => {
      downloadRequests.push(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: 'image/webp',
        body: PNG_FILE.buffer,
      });
    });

    await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '发起预约', exact: true })).toBeVisible();
    const fileInput = page.locator('[data-slot="image-upload-slot"] input[type="file"]');

    await fileInput.setInputFiles(PNG_FILE);
    await expect(page.getByText('mock：图片内容无法识别', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '提交预约', exact: true })).toBeDisabled();
    await expect(page.getByRole('img', { name: '调试前照片', exact: true })).toHaveCount(0);

    await fileInput.setInputFiles(PNG_FILE);
    const preview = page.getByRole('img', { name: '调试前照片', exact: true });
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('src', '/api/files/debug-before.webp');
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    expect(uploadAttempts).toBe(2);
    expect(downloadRequests).toHaveLength(1);
  });

  test('妆造反馈：已有业务图片通过 /api/files 加载，合法上传可替换并即时预览', async ({
    page,
  }) => {
    await installAuthenticatedMocks(page);
    await installMakeupSchedule(page);
    const downloaded: string[] = [];
    await page.route('**/api/files/makeup-existing.webp', (route) => {
      downloaded.push('makeup-existing.webp');
      return route.fulfill({
        status: 200,
        contentType: 'image/webp',
        body: PNG_FILE.buffer,
      });
    });
    await page.route('**/api/files/makeup-uploaded.webp', (route) => {
      downloaded.push('makeup-uploaded.webp');
      return route.fulfill({
        status: 200,
        contentType: 'image/webp',
        body: PNG_FILE.buffer,
      });
    });
    await page.route('**/api/files/upload', (route) =>
      route.fulfill(
        fulfill({
          id: 'makeup-uploaded.webp',
          filePath: 'makeup-uploaded.webp',
          bucketId: 'local',
          url: '/api/files/makeup-uploaded.webp',
        }),
      ),
    );

    await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
    const booking = page.locator('div[data-booking-id="makeup-upload-1"]').first();
    await expect(booking).toBeVisible({ timeout: 15_000 });
    await booking.getByRole('button', { name: '反馈详情', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '妆造 & 上镜反馈' })).toBeVisible();
    const existing = dialog.getByRole('img', { name: '妆造图', exact: true });
    await expect(existing).toHaveAttribute('src', '/api/files/makeup-existing.webp');
    await expect
      .poll(() => existing.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
      .toBe(true);
    expect(downloaded).toContain('makeup-existing.webp');

    // 先选择本地文件，上传成功后 hook 写入 /api/files URL，图片再经下载接口显示。
    await dialog.locator('input[type="file"]').first().setInputFiles(PNG_FILE);
    const uploaded = dialog.getByRole('img', { name: '妆造图', exact: true }).last();
    await expect(uploaded).toHaveAttribute('src', '/api/files/makeup-uploaded.webp');
    await expect.poll(() => uploaded.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    expect(downloaded).toContain('makeup-uploaded.webp');

    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
});

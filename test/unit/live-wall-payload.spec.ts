import { isLiveWallResponse, isStreamerWeekDetailResponse } from '@shared/live-wall';

/**
 * 大屏取数的响应体形状守卫。
 *
 * 这些用例锁定的是 2026-11-07 线上白屏（`Cannot read properties of undefined
 * (reading 'find')`）的根因：会话失效时网关返回 HTML，axios 不报错，`data` 成了
 * 字符串，页面在 `data?.rooms.find(...)` 处崩溃。守卫必须把这类响应判成非法，
 * 让取数层抛错、页面走「加载失败 + 重试」。
 */
const validWall = {
  generatedAt: '2026-11-09T10:00:00+08:00',
  today: '2026-11-09',
  currentHour: 10,
  rooms: [],
  degraded: { metrics: false },
};

describe('isLiveWallResponse', () => {
  it('合法响应通过', () => {
    expect(isLiveWallResponse(validWall)).toBe(true);
  });

  it('HTML 字符串（登录页/SPA 外壳）判为非法', () => {
    expect(isLiveWallResponse('<!doctype html><html></html>')).toBe(false);
  });

  it('缺 rooms 或 rooms 不是数组判为非法', () => {
    const { rooms: _rooms, ...withoutRooms } = validWall;
    expect(isLiveWallResponse(withoutRooms)).toBe(false);
    expect(isLiveWallResponse({ ...validWall, rooms: null })).toBe(false);
  });

  it('缺 degraded 判为非法（页面会读 degraded.metrics）', () => {
    const { degraded: _degraded, ...withoutDegraded } = validWall;
    expect(isLiveWallResponse(withoutDegraded)).toBe(false);
  });

  it('null / undefined 判为非法', () => {
    expect(isLiveWallResponse(null)).toBe(false);
    expect(isLiveWallResponse(undefined)).toBe(false);
  });
});

describe('isStreamerWeekDetailResponse', () => {
  const validWeek = {
    weekStart: '2026-11-09',
    weekEnd: '2026-11-15',
    bookings: [],
    totals: { revenue: 0, duration: 0, bookedHours: 0, count: 0 },
    degraded: { metrics: true },
  };

  it('合法响应通过', () => {
    expect(isStreamerWeekDetailResponse(validWeek)).toBe(true);
  });

  it('HTML 字符串判为非法', () => {
    expect(isStreamerWeekDetailResponse('<html></html>')).toBe(false);
  });

  it('缺 bookings / totals 判为非法', () => {
    const { bookings: _b, ...withoutBookings } = validWeek;
    const { totals: _t, ...withoutTotals } = validWeek;
    expect(isStreamerWeekDetailResponse(withoutBookings)).toBe(false);
    expect(isStreamerWeekDetailResponse(withoutTotals)).toBe(false);
  });
});

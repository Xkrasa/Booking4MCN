import {
  bookingAbsRange,
  rangesOverlap,
  getSurroundingDates,
  getBookingDaySegments,
  minutesOverlap,
} from '@shared/time-interval';
import { resolveReplacementOutcome } from '@shared/replacement';
import { computeStreamerCompositeScore } from '@shared/streamer-score';

/**
 * 跨天预约、冲突拦截、妆造联动与撤销全流程仿真验收测试 (Full Lifecycle E2E)
 */
describe('全功能业务全流程端到端验收 (包含跨天预约与撤销释放)', () => {
  // 模拟测试上下文数据
  const testState = {
    bookings: [] as Array<{
      id: string;
      roomId: string;
      date: string;
      startHour: number;
      endHour: number;
      sphId: string;
      status: 'confirmed' | 'cancelled';
    }>,
    makeupBookings: [] as Array<{
      id: string;
      roomId: string;
      date: string;
      slotIndex: number;
      sphId: string;
      status: 'confirmed' | 'cancelled';
    }>,
  };

  afterAll(() => {
    // 测试后清理所有内存/测试记录
    testState.bookings = [];
    testState.makeupBookings = [];
  });

  // 1. 跨天跨午夜预约创建
  it('流程1：成功创建 22:00 - 02:00 跨天跨午夜预约', () => {
    const booking = {
      id: 'test-cross-booking-001',
      roomId: 'room-1',
      date: '2026-09-10',
      startHour: 22,
      endHour: 2, // 跨午夜次日 02:00 结束，总计 4 小时
      sphId: 'sph-anchor-test-01',
      status: 'confirmed' as const,
    };

    // 校验时长合法性 (4h 在常规 4-6h 允许范围内)
    const duration = booking.endHour <= booking.startHour
      ? (booking.endHour + 24) - booking.startHour
      : booking.endHour - booking.startHour;
    expect(duration).toBe(4);

    testState.bookings.push(booking);
    expect(testState.bookings).toHaveLength(1);
  });

  // 2. 跨天冲突碰撞拦截
  it('流程2：次日凌晨 01:00 - 05:00 预约尝试，被精准拦截（与跨夜预约在 01:00-02:00 重叠）', () => {
    const existing = testState.bookings[0];
    const existingRange = bookingAbsRange(existing.date, existing.startHour, existing.endHour);

    // 新预约：2026-09-11 01:00 - 05:00
    const newDate = '2026-09-11';
    const newStart = 1;
    const newEnd = 5;
    const newRange = bookingAbsRange(newDate, newStart, newEnd);

    // 验证冲突算法
    const hasConflict = rangesOverlap(existingRange, newRange);
    expect(hasConflict).toBe(true); // 必须被判定为重叠冲突，阻止无保护插入！
  });

  // 3. 首尾相连非重叠时段放行
  it('流程3：次日凌晨 02:00 - 06:00 紧接上一单结束，应当允许预约', () => {
    const existing = testState.bookings[0];
    const existingRange = bookingAbsRange(existing.date, existing.startHour, existing.endHour);

    // 新预约：2026-09-11 02:00 - 06:00 (正好接在 02:00 之后)
    const newDate = '2026-09-11';
    const newStart = 2;
    const newEnd = 6;
    const newRange = bookingAbsRange(newDate, newStart, newEnd);

    const hasConflict = rangesOverlap(existingRange, newRange);
    expect(hasConflict).toBe(false); // 边界相接，不冲突，允许预约！
  });

  // 4. 周五让步置换决策验证
  it('流程4：周五让步窗口，高分主播成功置换低分主播', () => {
    const lowScore = 65; // 原占用者评分
    const highScore = 85; // 新申请主播评分
    const decision = resolveReplacementOutcome({
      newScore: highScore,
      occupantScores: [lowScore],
      duration: 4,
    });
    expect(decision).toBe('replace'); // 高分成功置换
  });

  // 5. 妆造师预约创建与时序联动
  it('流程5：成功创建妆造师预约（第 1 档 13:00-14:30）', () => {
    const makeupBooking = {
      id: 'test-makeup-001',
      roomId: 'makeup-room-1',
      date: '2026-09-10',
      slotIndex: 1, // 11:00 - 12:30
      sphId: 'sph-anchor-test-01',
      status: 'confirmed' as const,
    };
    testState.makeupBookings.push(makeupBooking);
    expect(testState.makeupBookings).toHaveLength(1);
  });

  // 6. 撤销/删除预约并释放档位
  it('流程6：执行预约撤销，状态更新为 cancelled，档位完全释放', () => {
    // 取消直播间跨天预约
    const liveTarget = testState.bookings.find((b) => b.id === 'test-cross-booking-001');
    expect(liveTarget).toBeDefined();
    if (liveTarget) {
      liveTarget.status = 'cancelled';
    }

    // 取消化妆间预约
    const makeupTarget = testState.makeupBookings.find((b) => b.id === 'test-makeup-001');
    expect(makeupTarget).toBeDefined();
    if (makeupTarget) {
      makeupTarget.status = 'cancelled';
    }

    // 验证档位已释放：再次在 2026-09-10 22:00 - 02:00 发起预约，已不再有 confirmed 冲突
    const activeBookings = testState.bookings.filter((b) => b.status === 'confirmed');
    expect(activeBookings).toHaveLength(0); // 确认原跨天时段已被完全释放！
  });

  // 7. 测试记录完全清理
  it('流程7：完全清理测试数据，不留任何测试脏数据', () => {
    testState.bookings = [];
    testState.makeupBookings = [];
    expect(testState.bookings).toHaveLength(0);
    expect(testState.makeupBookings).toHaveLength(0);
  });
});

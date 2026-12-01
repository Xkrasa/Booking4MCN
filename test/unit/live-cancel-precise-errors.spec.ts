import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';

import { fake } from '../helpers/test-doubles';
const BOOKING_ID = 'bk-live-1';

interface TargetRow {
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId: string;
  bookedBy: string | null;
  operatorName: string | null;
  status: string;
  roomName: string | null;
}

describe('LiveBookingService.cancelBooking — 拒绝原因精确报错（2026-09-11 拆分）', () => {
  let service: LiveBookingService;
  let mockDb: {
    select: jest.Mock;
    from: jest.Mock;
    leftJoin: jest.Mock;
    where: jest.Mock;
    limit: jest.Mock;
    update: jest.Mock;
    set: jest.Mock;
    returning: jest.Mock;
    execute: jest.Mock;
    transaction: jest.Mock;
  };

  const targetRow = (overrides: Partial<TargetRow> = {}): TargetRow => ({
    bookingDate: '2026-12-31',
    startHour: 10,
    endHour: 14,
    streamerNickname: '头部大主播',
    streamerSphId: 'sph-top',
    bookedBy: 'u-other',
    operatorName: '管理员甲',
    status: 'confirmed',
    roomName: '直播间A',
    ...overrides,
  });

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue([{ id: BOOKING_ID }]),
      execute: jest.fn().mockResolvedValue([]),
      // 取消路径已事务化：替身把事务句柄指回自身，链式 update/set/where/returning 继续复用
      transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockDb)),
    };
    service = new LiveBookingService(
      fake(mockDb),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
    );
  });

  it('预约不存在 → 404「预约不存在」', async () => {
    mockDb.limit.mockResolvedValueOnce([]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');
    await expect(promise).rejects.toBeInstanceOf(NotFoundException);
    await expect(promise).rejects.toThrow('预约不存在');
  });

  it('状态非 confirmed → 400「当前预约状态不可取消」', async () => {
    mockDb.limit.mockResolvedValueOnce([targetRow({ status: 'cancelled' })]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');
    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('当前预约状态不可取消');
  });

  it('无权操作他人预约 → 403「无权取消他人预约」', async () => {
    mockDb.limit
      .mockResolvedValueOnce([targetRow({ operatorName: '管理员甲' })])
      .mockResolvedValueOnce([]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');
    await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
    await expect(promise).rejects.toThrow('无权取消他人预约');
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('复查更新未命中（并发竞态）→ 409「预约状态已变化，请刷新后重试」', async () => {
    mockDb.limit.mockResolvedValueOnce([targetRow({ bookedBy: 'u-zhu' })]);
    mockDb.returning.mockResolvedValueOnce([]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');
    await expect(promise).rejects.toBeInstanceOf(ConflictException);
    await expect(promise).rejects.toThrow('预约状态已变化，请刷新后重试');
  });

  it('预约时段已过 → 400「该预约时段已过，不允许取消」（既有行为不回归）', async () => {
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ bookingDate: '2026-01-01' }),
    ]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');
    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('该预约时段已过，不允许取消');
  });
});

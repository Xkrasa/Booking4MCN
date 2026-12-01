import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';

import { fake } from '../helpers/test-doubles';
/**
 * 直播域：用户侧取消路径 **vs** 管理员强删端点。
 *
 * 这条对比是本仓一处**反直觉裁定**的护栏（见 `CONTEXT.md` 的「取消」词条）：
 *   - 用户侧取消路径对「已过」**对所有人拒绝**，且**没有管理员分支**
 *     （调用点硬编码 `isAdmin: false`）——管理员走这条路同样被拒；
 *   - 管理员清理已过/异常预约的唯一入口是 `admin-schedule` 的强删端点，
 *     它**没有已过前置**，对历史残留恒可用。
 * 所以「管理员能不能清理已过预约」的答案是能，但入口不是取消路径。
 *
 * 只测外部行为（异常类型与文案、可观测的写入副作用），不测内部步骤顺序。
 * 已过 + 活跃这一条的错误文案由 `live-cancel-precise-errors.spec.ts` 覆盖，此处不重复。
 */

const BOOKING_ID = 'bk-live-ended';
const ADMIN_ID = 'u-admin';
const ADMIN_NAME = '管理员乙';

interface LiveTargetRow {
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

const liveTargetRow = (overrides: Partial<LiveTargetRow> = {}): LiveTargetRow => ({
  // 过去日期：无论谁来看都「已过」
  bookingDate: '2026-01-01',
  startHour: 10,
  endHour: 14,
  streamerNickname: '小鱼',
  streamerSphId: 'SPH1',
  bookedBy: 'u-other',
  operatorName: '管理员甲',
  status: 'confirmed',
  roomName: '直播间A',
  ...overrides,
});

function makeLiveService(rows: unknown[]): {
  service: LiveBookingService;
  db: Record<string, jest.Mock>;
} {
  const db: Record<string, jest.Mock> = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(rows),
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    returning: jest.fn().mockResolvedValue([{ id: BOOKING_ID }]),
    execute: jest.fn().mockResolvedValue([]),
    // 强删路径的直播状态变更与关联妆造级联在事务内（review P1-1.2）
    transaction: jest.fn(async (cb: (handle: unknown) => Promise<unknown>) =>
      cb(db),
    ),
  };
  const service = new LiveBookingService(
    fake(db),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
  );
  return { service, db };
}

function makeAdminService(options: {
  returningRows: unknown[];
  removedRows?: unknown[];
  currentRows?: unknown[];
}): {
  service: AdminScheduleService;
  db: Record<string, jest.Mock>;
} {
  const currentRows = options.currentRows ?? [{ status: 'confirmed', cancelReason: null }];
  const db: Record<string, jest.Mock> = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    returning: jest.fn().mockResolvedValue(options.returningRows),
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    limit: jest
      .fn()
      .mockResolvedValueOnce(currentRows)
      .mockResolvedValue(options.removedRows ?? []),
    execute: jest.fn().mockResolvedValue([]),
    transaction: jest.fn(async (cb: (handle: unknown) => Promise<unknown>) =>
      cb(db),
    ),
  };
  const service = new AdminScheduleService(
    fake(db),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
  );
  return { service, db };
}

describe('直播用户侧取消路径：已过对所有人拒绝，且没有管理员分支', () => {
  it('运营取消已过 confirmed → 400「该预约时段已过，不允许取消」，且未产生任何写入', async () => {
    const { service, db } = makeLiveService([liveTargetRow({ status: 'confirmed' })]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');

    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('该预约时段已过，不允许取消');

    // 拒绝发生在决策第一步：既不改预约行，也不写考勤/违约相关表
    expect(db.update).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('管理员走同一条用户侧路径 → 同样被拒（该路径不查管理员身份）', async () => {
    const { service, db } = makeLiveService([liveTargetRow({ status: 'confirmed' })]);

    const promise = service.cancelBooking(BOOKING_ID, ADMIN_ID, '清理历史残留', ADMIN_NAME);

    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('该预约时段已过，不允许取消');
    expect(db.update).not.toHaveBeenCalled();
  });

  it('已过 + 非活跃 → 400「当前预约状态不可取消」（状态先于已过的裁定落点）', async () => {
    const { service } = makeLiveService([liveTargetRow({ status: 'cancelled' })]);

    const promise = service.cancelBooking(BOOKING_ID, 'u-zhu', '临时有事', '郑七');

    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('当前预约状态不可取消');
  });
});

describe('管理员强删端点：已过预约的清理入口', () => {
  it('已过预约可被强删（无已过前置）→ 标记为取消，返回成功', async () => {
    const { service, db } = makeAdminService({ returningRows: [{ id: BOOKING_ID }] });

    await expect(service.deleteBooking(BOOKING_ID, ADMIN_ID, ADMIN_NAME)).resolves.toMatchObject({
      success: true,
    });

    const setArg = db.set.mock.calls[0][0] as { status: string; cancelReason: string };
    expect(setArg.status).toBe('cancelled');
    expect(setArg.cancelReason).toBe('管理员强制取消');
  });

  it('记录不存在 → 404「预约记录不存在」（存在性仍是前置）', async () => {
    const { service } = makeAdminService({ returningRows: [], currentRows: [] });

    await expect(service.deleteBooking(BOOKING_ID, ADMIN_ID, ADMIN_NAME)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('强删不写考勤/违约表（管理员取消不判违约）', async () => {
    const { service, db } = makeAdminService({ returningRows: [{ id: BOOKING_ID }] });

    await service.deleteBooking(BOOKING_ID, ADMIN_ID, ADMIN_NAME);

    expect(db.execute).not.toHaveBeenCalled();
  });

  it('已终态预约强删被拒（用户取消原因与置换事实不丢失）', async () => {
    const { service } = makeAdminService({
      returningRows: [{ id: BOOKING_ID }],
      currentRows: [{ status: 'cancelled', cancelReason: '临时有事' }],
    });

    await expect(service.deleteBooking(BOOKING_ID, ADMIN_ID, ADMIN_NAME)).rejects.toThrow(
      '该预约已处于终态',
    );
  });

  it('已终态预约强删被拒：用户取消原因不被复写', async () => {
    const { service, db } = makeAdminService({
      returningRows: [{ id: BOOKING_ID }],
      currentRows: [{ status: 'replaced', cancelReason: '被高分替换' }],
    });

    await expect(service.deleteBooking(BOOKING_ID, ADMIN_ID, ADMIN_NAME)).rejects.toThrow(
      '该预约已处于终态',
    );
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('管理员改时段：状态收枚举（终态复活被拒绝）', () => {
  it('DTO 状态字段走枚举校验，不再接受自由字符串', async () => {
    const dtoSource = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/dto/booking.dto.ts'),
      'utf-8',
    );
    expect(dtoSource).toContain('ForceUpdateStatusEnum');
    expect(dtoSource).not.toMatch(/status\?: string/);
  });

  it('枚举含终态取值：改签接口终态之间允许流转（业务方拍板都可以改）', async () => {
    const dtoSource = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/dto/booking.dto.ts'),
      'utf-8',
    );
    expect(dtoSource).toContain("cancelled = 'cancelled'");
    expect(dtoSource).toContain("replaced = 'replaced'");
  });

  it('经改时段写入 cancelled 必须带取消原因', async () => {
    const adminSource = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/modules/admin-schedule/admin-schedule.service.ts'),
      'utf-8',
    );
    expect(adminSource).toContain('经改时段取消预约必须填写取消原因');
    expect(adminSource).toContain("patch.cancelReason = body.cancelReason?.trim()");
  });
});

import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';

/**
 * 直播取消的事务边界（票 05）。
 *
 * 能证明什么：状态、违约考勤、级联妆造、两条通知入队、强制审计**都拿到同一个事务
 * 句柄**——这是「一起提交或一起回滚」的必要条件，也正是此前缺的那一步（当时除状态外
 * 全是散落的独立语句，违约写入还被 try/catch 吞掉）。
 *
 * 不能证明什么：真实回滚与并发（需要隔离库）。那两条留给集成用例，见票 05 的部署注意。
 */

const BOOKING_ID = 'bk-live-1';
const USER_ID = 'u-owner';

interface TargetRow {
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId: string;
  bookedBy: string;
  operatorName: string;
  status: string;
  roomName: string;
}

/** 北京时间的「当前小时」，用于构造「距开播不足 30 分钟」的爽约场景 */
function beijingHour(): number {
  return new Date(Date.now() + 8 * 3600_000).getUTCHours();
}

function futureTarget(): TargetRow {
  return {
    bookingDate: '2099-01-05',
    startHour: 10,
    endHour: 12,
    streamerNickname: '小鱼',
    streamerSphId: 'sph-1',
    bookedBy: USER_ID,
    operatorName: '运营甲',
    status: 'confirmed',
    roomName: 'B12-A1',
  };
}

function nearStartTarget(): TargetRow {
  const hour = beijingHour();
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    ...futureTarget(),
    bookingDate: today,
    startHour: hour,
    endHour: Math.min(hour + 1, 24),
  };
}

function makeService(options: {
  target?: TargetRow;
  /** 违约考勤写入是否失败 */
  attendanceFails?: boolean;
  /** 条件更新是否命中（false 模拟并发抢先取消） */
  updateHits?: boolean;
} = {}) {
  const target = options.target ?? futureTarget();
  const sets: Array<Record<string, unknown>> = [];
  let executeCount = 0;

  const selectChain = {
    from: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue([target]),
  };

  const tx = {
    update: jest.fn(() => ({
      set: (values: Record<string, unknown>) => {
        sets.push(values);
        return {
          where: () => ({
            returning: jest
              .fn()
              .mockResolvedValue(options.updateHits === false ? [] : [{ id: BOOKING_ID }]),
          }),
        };
      },
    })),
    execute: jest.fn(async () => {
      executeCount += 1;
      if (options.attendanceFails) throw new Error('attendance write failed');
      return [];
    }),
  };

  const db = {
    select: jest.fn().mockReturnValue(selectChain),
    transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    execute: jest.fn().mockResolvedValue([]),
  };

  const outbox = { enqueue: jest.fn().mockResolvedValue({ inserted: true }) };
  const audit = { recordRequired: jest.fn().mockResolvedValue(undefined), record: jest.fn() };

  const service = new LiveBookingService(
    db as never,
    outbox as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    audit as never,
  );

  return {
    service,
    db,
    tx,
    sets,
    outbox,
    audit,
    getExecuteCount: () => executeCount,
  };
}

describe('LiveBookingService.cancelBooking — 事务边界', () => {
  it('状态、考勤、级联妆造、两条通知与强制审计都走同一个事务句柄', async () => {
    const { service, db, tx, sets, outbox, audit } = makeService();

    const res = await service.cancelBooking(BOOKING_ID, USER_ID, '临时有事', '管理员乙');

    expect(db.transaction).toHaveBeenCalledTimes(1);
    // 第一次 update 是直播预约本身（状态置取消）
    expect(sets[0]).toMatchObject({ status: 'cancelled', cancelReason: '临时有事' });
    // 通知：直播状态 + 级联妆造，两次入队都带事务执行器（第 4 个参数）
    expect(outbox.enqueue).toHaveBeenCalled();
    for (const call of outbox.enqueue.mock.calls) {
      expect(call[3]).toBe(tx);
    }
    // 强制审计也在事务内
    expect(audit.recordRequired).toHaveBeenCalledTimes(1);
    expect(audit.recordRequired.mock.calls[0][1]).toBe(tx);
    expect(res.success).toBe(true);
  });

  it('违约考勤写失败 → 整体失败，不返回成功文案、不发通知', async () => {
    const { service, outbox, getExecuteCount } = makeService({
      target: nearStartTarget(),
      attendanceFails: true,
    });

    await expect(
      service.cancelBooking(BOOKING_ID, USER_ID, '临时有事', '管理员乙'),
    ).rejects.toThrow('attendance write failed');
    expect(getExecuteCount()).toBeGreaterThan(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('并发抢先取消（条件更新未命中）→ 409，且不发通知', async () => {
    const { service, outbox } = makeService({ updateHits: false });

    await expect(
      service.cancelBooking(BOOKING_ID, USER_ID, '临时有事', '管理员乙'),
    ).rejects.toThrow('预约状态已变化');
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });
});

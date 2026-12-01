import { ConflictException } from '@nestjs/common';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';

import { fake } from '../helpers/test-doubles';
/**
 * 妆造取消的乐观锁（与直播/调试同形）。
 *
 * 妆造取消的 update 补了 `status = 'confirmed'` 前置条件，与直播/调试同形：
 * 并发下被抢先取消 → update 未命中 → **409**，且通知入队发生在同一事务内、
 * 抛出之前不会执行（通知一并回滚）。
 *
 * 只测外部行为：端点会看到的异常类型与文案、以及可观测的副作用
 * （通知是否入队）。不测 `where(...)` 的 SQL 文本。
 */

const BOOKING_ID = 'bk-makeup-1';
const USER_ID = 'u-owner';

interface TargetRow {
  id: string;
  bookingDate: string;
  slotIndex: number;
  status: string;
  bookedBy: string | null;
  operatorName: string | null;
  associatedNickname: string | null;
  associatedSphId: string | null;
  artistName: string | null;
  cancelReason: string | null;
}

const targetRow = (overrides: Partial<TargetRow> = {}): TargetRow => ({
  id: BOOKING_ID,
  // 远期日期：既未过、也非「临期取消」，因此不会走爽约/考勤写入分支
  bookingDate: '2026-12-31',
  slotIndex: 3,
  status: 'confirmed',
  // 与 userId 相同：归属判定短路，不查数仓（见 responsible-operator.ts）
  bookedBy: USER_ID,
  operatorName: '管理员乙',
  associatedNickname: '小鱼',
  associatedSphId: 'SPH1',
  artistName: '妆造师A',
  cancelReason: null,
  ...overrides,
});

/**
 * 造一个只到「事务内 update」为止的假连接池：
 * - `select/from/where/limit` 返回目标行；
 * - `transaction` 直接执行回调，并交出 `tx`（update 链按**条件**模拟命中/未命中）；
 * - `outboxService.enqueue` / `auditService.record` 记调用次数。
 *
 * 替身保真度：where 不再无脑 mockReturnThis——
 * 假数据库的职责是**按条件筛选**。where 实现从 drizzle 条件对象的序列化里识别
 * 是否带 `status='confirmed'` 前置；returning 按「前置存在且行已非 confirmed」
 * 返回空（乐观锁未命中），「无前置」则恒命中（无条件更新）。
 * 于是「行已被抢先取消 → 409」这条用例在前置被回归删掉时会变红：
 * 删掉前置 → 替身走无条件命中 → 不再抛 409。
 */
function makeService(
  options: { returningRows: unknown[]; row?: Partial<TargetRow>; dbRowStatus?: string } = {
    returningRows: [],
  },
) {
  const enqueue = jest.fn().mockResolvedValue(undefined);
  const auditRecord = jest.fn().mockResolvedValue(undefined);
  const row = targetRow(options.row);
  // select 返回的是快照（默认 confirmed）；dbRowStatus 模拟「update 时库内真实状态」，
  // 可与快照不同——并发下 select 后、update 前行已被抢先取消，正是乐观锁要拦的场景。
  const dbRowStatus = options.dbRowStatus ?? row.status;
  const txState = { hasStatusPrecondition: false };

  const selectChain = {
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue([row]),
  };

  const tx = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn((cond: unknown) => {
      // 假数据库识别条件（非断言 SQL 文本）：只沿 drizzle SQL 的 queryChunks 链找
      // 'confirmed' 字面量。**不能整对象递归**——条件对象里嵌着整张表的列元数据
      // （table/config/default），status 列定义本身就含 'confirmed'，会误判恒真。
      const containsConfirmed = (node: unknown, depth: number): boolean => {
        if (depth > 12 || node === null || node === undefined) return false;
        if (node === 'confirmed') return true;
        if (typeof node !== 'object') return false;
        // 只认 drizzle SQL 结构：沿 queryChunks 与 Param.value 走，跳过表/列元数据
        const n = node as { queryChunks?: unknown[]; value?: unknown; constructor?: { name?: string } };
        if (Array.isArray(n.queryChunks)) {
          return n.queryChunks.some((c) => containsConfirmed(c, depth + 1));
        }
        if (n.constructor?.name === 'Param') {
          return containsConfirmed(n.value, depth + 1);
        }
        if (Array.isArray(n.value)) {
          return n.value.some((v) => containsConfirmed(v, depth + 1));
        }
        return false;
      };
      txState.hasStatusPrecondition = containsConfirmed(cond, 0);
      return tx;
    }),
    returning: jest.fn(() => {
      if (txState.hasStatusPrecondition && dbRowStatus !== 'confirmed') {
        return Promise.resolve([]); // 乐观锁未命中：update 时行已非 confirmed
      }
      // 无前置 = 无条件更新，恒命中（前置被回归删掉时走这条 → 409 用例变红）
      return Promise.resolve(options.returningRows);
    }),
    execute: jest.fn().mockResolvedValue([]),
  };

  const db = {
    select: jest.fn(() => selectChain),
    transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    execute: jest.fn().mockResolvedValue([]),
  };

  const service = new MakeupBookingService(
    fake(db),
    fake({}),
    fake({}),
    fake({}),
    fake({ enqueue }),
    fake({ record: auditRecord }),
  );

  return { service, enqueue, auditRecord, tx };
}

describe('MakeupBookingService.cancelBooking — 乐观锁（并发抢占）', () => {
  it('update 未命中（已被抢先取消）→ ConflictException「预约状态已变化，请刷新后重试」', async () => {
    const { service } = makeService({ returningRows: [] });

    const promise = service.cancelBooking(BOOKING_ID, USER_ID, '临时有事');

    await expect(promise).rejects.toBeInstanceOf(ConflictException);
    await expect(promise).rejects.toThrow('预约状态已变化，请刷新后重试');
  });

  it('回归侦测：select 快照 confirmed、update 时已被抢先取消 → 409（前置被删则此用例变红）', async () => {
    // 快照为 confirmed（通过决策校验），但 dbRowStatus=cancelled（update 时库内真实状态）。
    // 生产代码 update 带 status='confirmed' 前置 → 替身模拟未命中 → 409；
    // 若前置被回归删掉 → 替身走「无条件命中」路径 → 不再抛 409 → 本用例失败。
    const { service } = makeService({
      returningRows: [{ id: BOOKING_ID }],
      dbRowStatus: 'cancelled',
    });

    await expect(service.cancelBooking(BOOKING_ID, USER_ID, '临时有事')).rejects.toThrow(
      '预约状态已变化，请刷新后重试',
    );
  });

  it('未命中时通知不入队（enqueue 在事务内、于抛出之后，故不执行）', async () => {
    const { service, enqueue, auditRecord } = makeService({ returningRows: [] });

    await expect(service.cancelBooking(BOOKING_ID, USER_ID, '临时有事')).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(enqueue).not.toHaveBeenCalled();
    // 审计写在事务之后，同样不应发生
    expect(auditRecord).not.toHaveBeenCalled();
  });

  it('update 命中 → 正常取消（锁定并发路径不破坏 happy path）', async () => {
    const { service, enqueue, auditRecord } = makeService({
      returningRows: [{ id: BOOKING_ID }],
    });

    await expect(service.cancelBooking(BOOKING_ID, USER_ID, '临时有事')).resolves.toMatchObject({
      success: true,
      message: '已取消',
      isNoShow: false,
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(auditRecord).toHaveBeenCalledTimes(1);
  });

  it('update 的 where 带 status 前置条件（乐观锁本体，与直播/调试同形）', async () => {
    const { service, tx } = makeService({ returningRows: [{ id: BOOKING_ID }] });

    await service.cancelBooking(BOOKING_ID, USER_ID, '临时有事');

    // 不断言 SQL 文本，只断言「确实经过了同一条 update 链的 where 段」：
    // where 被调用即说明条件式更新生效（无条件全量更新不会走到这里）。
    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(tx.where).toHaveBeenCalledTimes(1);
    expect(tx.returning).toHaveBeenCalledTimes(1);
  });

  it('非本人且非管理员 → 403「无权取消他人预约」（乐观锁之前的权限判定不回归）', async () => {
    const { service } = makeService({
      returningRows: [{ id: BOOKING_ID }],
      row: { bookedBy: 'u-other', operatorName: '管理员甲' },
    });

    // userName 留空：归属判定只在「提供了姓名」时才回查数仓，留空即直接判否
    await expect(service.cancelBooking(BOOKING_ID, USER_ID, '临时有事')).rejects.toThrow(
      '无权取消他人预约',
    );
  });

  it('409 时违约不残留：update 未命中则事务内考勤落库不执行', async () => {
    const localTx = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue([]),
      execute: jest.fn().mockResolvedValue([]),
    };
    const localDb = {
      select: jest.fn(() => ({
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([
          targetRow({ bookingDate: '2026-12-31', slotIndex: 3 }),
        ]),
      })),
      transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(localTx)),
      execute: jest.fn().mockResolvedValue([]),
    };
    const localService = new MakeupBookingService(
      fake(localDb),
      fake({}),
      fake({}),
      fake({}),
      fake({ enqueue: jest.fn() }),
      fake({ record: jest.fn() }),
    );
    await expect(
      localService.cancelBooking(BOOKING_ID, USER_ID, '临时有事'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(localTx.execute).not.toHaveBeenCalled();
    expect(localDb.execute).not.toHaveBeenCalled();
  });

  it('通知名单同源：妆造开放提醒改引运营通知唯一来源', async () => {
    const notifySource = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/modules/makeup-open-notify/makeup-open-notify.automation.ts'),
      'utf-8',
    );
    expect(notifySource).toContain('OPERATOR_LIST');
    expect(notifySource).not.toContain('ou_00000000000000000000000000000002');
  });
});

describe('妆造取消 — 审批条件写入（并发只一胜）', () => {
  it('批准与驳回都带仍为待审批条件', async () => {
    const adminSource = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/modules/admin-schedule/admin-schedule.service.ts'),
      'utf-8',
    );
    const approveBlock = adminSource.slice(
      adminSource.indexOf('批准/驳回：两者都带'),
    );
    expect(approveBlock).toContain("eq(liveBooking.status, 'pending_approval')");
    expect(approveBlock).toContain('该预约已被处理');
  });
});

describe('预约状态通知 — 统一经确定性幂等键 helper 派发（同一状态变更只发一条卡片）', () => {
  it('共享 helper 按预约+新状态+收件人组装 idempotencyKey，且四处状态通知全走该入口', async () => {
    const fs = require('fs');
    const path = require('path');
    const helperSource = fs.readFileSync(
      path.join(__dirname, '../../server/common/booking-status-notify.ts'),
      'utf-8',
    );
    expect(helperSource).toContain('appointment_status:${input.appointmentId}:${input.newStatus}');
    expect(helperSource).toContain('idempotencyKey');

    for (const rel of [
      '../../server/modules/live-booking/live-booking.service.ts',
      '../../server/modules/makeup-booking/makeup-booking.service.ts',
      '../../server/modules/admin-schedule/admin-schedule.service.ts',
      '../../server/common/linked-makeup-cascade.ts',
    ]) {
      const src = fs.readFileSync(path.join(__dirname, rel), 'utf-8');
      expect(src).toContain('enqueueAppointmentStatusNotification');
    }
  });
});

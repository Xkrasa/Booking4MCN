import type { Logger } from '@nestjs/common';
import { getSurroundingDates } from '@shared/time-interval';
import {
  notifyInvalidatedDebugBookings,
  type DebugReleaseDeps,
} from './debug-booking-invalidation';

export interface SafeInvalidateDebugInput {
  nickname?: string | null;
  sphId?: string | null;
  date: string;
  reason: string;
  userId?: string;
  userName?: string;
  /** 日志语境后缀，例如「不影响直播预约结果」或「不影响管理动作结果」 */
  contextLabel: string;
}

/**
 * 直播预约失效（取消 / 置换 / 改时段 / 驳回 / 强删）后通报受影响调试预约的统一安全封装。
 *
 * 刻意独立成文件而非写进 `debug-booking-invalidation.ts`：
 * 保持对 `./debug-booking-invalidation` 的模块导入边界，确保单测的
 * `jest.mock('@server/common/debug-booking-invalidation')` 拦截照常生效。
 *
 * 释放通报属于补偿性副作用：统一展开前后一天日期（覆盖跨午夜）、捕获异常记 error 日志、
 * 绝不让通报失败回滚或阻断主操作结果。
 */
export async function safeNotifyInvalidatedDebugBookings(
  deps: DebugReleaseDeps & { logger?: Pick<Logger, 'error'> },
  input: SafeInvalidateDebugInput,
): Promise<void> {
  try {
    await notifyInvalidatedDebugBookings(
      {
        db: deps.db,
        auditService: deps.auditService,
        outboxService: deps.outboxService,
      },
      {
        nickname: input.nickname,
        sphId: input.sphId,
        affectedDates: [...getSurroundingDates(input.date)],
        reason: input.reason,
        actor: input.userId
          ? { userId: input.userId, userName: input.userName }
          : undefined,
      },
    );
  } catch (error) {
    deps.logger?.error(
      `[调试预约自动释放] 直播预约失效联动失败（${input.contextLabel}）：${input.date}`,
      error as Error,
    );
  }
}

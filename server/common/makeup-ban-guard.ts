import { BadRequestException, type Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { SqlExecutor } from '@server/common/booking-lock';
import { streamerMatchCondition } from '@server/common/streamer-match';
import type { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { isPlaceholderSphId } from '@shared/live-booking';

export interface MakeupBanGuardDeps {
  db: SqlExecutor;
  makeupAttendanceService: Pick<MakeupAttendanceService, 'evaluateMakeupBan'>;
  logger?: Pick<Logger, 'error' | 'debug'>;
}

/**
 * 校验主播未被妆造域永久封禁（全历史累计折算违约 ≥ 4，须管理员解除）。
 *
 * `LiveBookingService.createCombinedBooking` 与 `MakeupBookingService.createBooking` 共用本守卫：
 * - 占位 SphID（TRIAL / NEW_STREAMER / SPH_ADMIN）先归零，仅按昵称匹配；
 * - 命中时触发一次 `evaluateMakeupBan` 自愈纠偏并复查，仍命中则抛 `BadRequestException`；
 * - 底层非 `BadRequestException` 异常按兼容降级跳过（记录 debug 日志）。
 */
export async function assertNotMakeupBanned(
  deps: MakeupBanGuardDeps,
  sphId: string,
  nickname: string,
): Promise<void> {
  const rawSphId = sphId?.trim();
  const keySphId = isPlaceholderSphId(rawSphId) ? '' : rawSphId;
  const keyNickname = nickname?.trim();
  if (!keySphId && !keyNickname) return;

  const where = streamerMatchCondition(
    'sph_id',
    'nickname',
    keySphId,
    keyNickname,
  );
  try {
    const rows = (await deps.db.execute(sql`
      SELECT banned_by FROM makeup_streamer_ban
      WHERE ${where}
    `)) as unknown as Array<{ banned_by?: string | null }>;
    if (rows.length > 0) {
      const hasManualBan = rows.some(
        (r) => r.banned_by !== undefined && (r.banned_by ?? '').trim() !== '系统自动',
      );
      if (hasManualBan) {
        throw new BadRequestException(
          '该主播已被管理员全站封禁，请联系管理员解除',
        );
      }
      // 读取处兜底自愈：折算分已低于永久封禁门槛的系统自动封禁即时解除
      await deps.makeupAttendanceService
        .evaluateMakeupBan(keyNickname, keySphId || undefined)
        .catch((e: unknown) => {
          deps.logger?.error(
            `封禁纠偏失败：${e instanceof Error ? e.message : String(e)}`,
          );
        });
      const remaining = (await deps.db.execute(sql`
        SELECT banned_by FROM makeup_streamer_ban
        WHERE ${where}
        LIMIT 1
      `)) as unknown as Array<{ banned_by?: string | null }>;
      if (remaining.length > 0) {
        throw new BadRequestException(
          '该主播累计违约已达上限，已被禁止预约妆造，请联系管理员解除',
        );
      }
    }
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    deps.logger?.debug(
      `makeup_streamer_ban 校验跳过：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

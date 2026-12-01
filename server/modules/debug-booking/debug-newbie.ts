import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { isValidDateStr } from '@shared/booking-window';
import {
  DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE,
  type DebugNewbieCheckResponse,
} from '@shared/debug-booking';
import { isNewbieStreamerOnDate } from '@server/common/debug-live-match';

/**
 * 新人判定预检：当日该昵称是否存在非终态**试播**。
 *
 * 从 `DebugBookingService` 抽出：它只依赖一次按昵称的查表，与创建/确认/封禁没有共享状态。
 * 前端据此在选定主播后立即禁用/启用「新人主播」人群——不用等到提交时才被拒。
 */
export async function checkDebugNewbie(
  db: PostgresJsDatabase,
  bookingDate: string,
  nickname: string,
): Promise<DebugNewbieCheckResponse> {
  if (!isValidDateStr(bookingDate ?? '')) {
    throw new BadRequestException('日期格式无效（应为 YYYY-MM-DD）');
  }
  const key = (nickname ?? '').trim();
  const isNewbie = key
    ? await isNewbieStreamerOnDate(db, bookingDate, key)
    : false;

  return {
    isNewbie,
    message: isNewbie
      ? '该主播为新人主播，可选择「新人主播」人群'
      : DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE,
  };
}

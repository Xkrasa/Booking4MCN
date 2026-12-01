import { ForbiddenException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { eq } from 'drizzle-orm';
import { streamerScore } from '@server/database/schema';
import { isAdminUserId } from '@server/common/admin-ids';

/** 数仓 operator 字段的占位值（非真实运营名，展示与权限判定均不采用） */
export const OPERATOR_PLACEHOLDER_NAMES = new Set(['数仓同步', '未知']);

/**
 * 查询主播当前（数仓最新同步的）责任运营名；占位值或未收录时返回 null。
 */
export async function getCurrentOperatorName(
  db: PostgresJsDatabase,
  sphId: string,
): Promise<string | null> {
  const key = (sphId ?? '').trim();
  if (!key) return null;
  const rows = await db
    .select({ operator: streamerScore.operator })
    .from(streamerScore)
    .where(eq(streamerScore.sphId, key))
    .limit(1);
  const operator = rows[0]?.operator?.trim();
  return operator && !OPERATOR_PLACEHOLDER_NAMES.has(operator) ? operator : null;
}

/**
 * 预约归属判定（取消/反馈编辑共用口径，与总览展示一致）：
 * bookedBy 本人，或 userName 与「预约时运营快照 operatorName」「数仓现任责任运营」精确匹配。
 * 姓名精确比对（不做前缀剥离），与 makeup/live 取消路径历史口径保持一致。
 */
export async function isResponsibleBookingOwner(
  db: PostgresJsDatabase,
  options: {
    bookedBy?: string | null;
    operatorName?: string | null;
    sphId?: string | null;
    userId: string;
    userName: string;
  },
): Promise<boolean> {
  if (options.bookedBy === options.userId) return true;
  const current = (options.userName ?? '').trim();
  if (!current) return false;
  if ((options.operatorName ?? '').trim() === current) return true;
  const warehouseOperator = await getCurrentOperatorName(db, options.sphId ?? '');
  return warehouseOperator === current;
}

/**
 * 责任运营校验：签约主播仅责任运营（数仓每日同步的 streamer_score.operator 快照）
 * 或管理员可发起预约。
 * - skip=true（trial / 新人场景）直接放行；
 * - 填了 SphID 但数仓无记录 → 拦截（无法确认责任运营，默认不可预约）；
 * - 仅昵称且数仓无记录 → 未签约新人放行；
 * - 数仓有记录 → operator 必须与当前登录用户一致。
 *
 * 本地 operator 为占位值（数仓同步写入）时，若调用方提供
 * resolveWarehouseOperator，则回退查数仓最新责任运营再比对。
 */
export async function assertResponsibleOperator(
  db: PostgresJsDatabase,
  sphId: string,
  nickname: string,
  options: {
    skip: boolean;
    userId: string;
    userName: string;
    resolveWarehouseOperator?: (sphId: string) => Promise<string | null>;
    /**
     * 权限预演（管理员专用）：即使 userId 是管理员，也按普通运营跑这条校验。
     * 用于「以运营身份预演」时暴露运营侧会被拦截的问题，不改变真实提交的行为。
     */
    treatAsNonAdmin?: boolean;
  },
): Promise<void> {
  if (options.skip) return;
  if (!options.treatAsNonAdmin && isAdminUserId(options.userId)) return;
  const keySphId = (sphId ?? '').trim();
  const keyNickname = (nickname ?? '').trim();
  if (!keySphId && !keyNickname) return;

  const rows = await db
    .select({ operator: streamerScore.operator })
    .from(streamerScore)
    .where(
      keySphId ? eq(streamerScore.sphId, keySphId) : eq(streamerScore.nickname, keyNickname),
    )
    .limit(1);

  if (rows.length === 0) {
    if (keySphId) {
      throw new ForbiddenException(
        `数仓未收录该主播（${keySphId}），无法确认责任运营，默认不可发起预约；未签约新人请走试播（trial）或联系管理员`,
      );
    }
    return;
  }

  let owner = (rows[0].operator ?? '').trim();
  // 占位运营名不可用于权限判定：回退查数仓最新责任运营
  if ((!owner || OPERATOR_PLACEHOLDER_NAMES.has(owner)) && options.resolveWarehouseOperator) {
    try {
      const resolved = await options.resolveWarehouseOperator(keySphId);
      if (resolved) owner = resolved;
    } catch {
      // 数仓不可用时保持原值，按下方规则拦截
    }
  }
  const current = (options.userName ?? '').trim();
  if (owner && (!current || !ownerMatches(owner, current))) {
    if (OPERATOR_PLACEHOLDER_NAMES.has(owner)) {
      throw new ForbiddenException(
        `该主播暂未关联责任运营，仅管理员可发起预约（当前登录：${current}）；如需代约请联系管理员`,
      );
    }
    throw new ForbiddenException(
      `该主播的责任运营为【${owner}】，仅责任运营可发起预约（当前登录：${current}）；如需代约请联系管理员`,
    );
  }
}

/** 数仓运营名可能带编号后缀（如「运营甲0040」），登录名常为纯姓名：仅剥离尾部数字后精确比对，避免「李明」误匹配「李明杰」 */
function ownerMatches(owner: string, current: string): boolean {
  if (owner === current) return true;
  return owner.replace(/\d+$/u, '') === current;
}

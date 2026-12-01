import type { WarehouseDeps } from './external-streamer-rank';
import { normalizeSphId } from './external-streamer-shared';

/**
 * 直播时长取数（考勤自动判定用）。
 *
 * 为什么独立成文件：这一组只服务「今天该不该判有效开播」，与排行、形态、评分无关；
 * 口径还容易出错（只统计 `effect_live=有效开播`、当天数据未刷入时返回 `ready:false` 而不是 0），
 * 值得单独一屏看完。
 */
/**
 * 批量查询多个主播在指定北京日期（YYYY-MM-DD）的有效直播时长（小时）。
 * 数据源：live_daily_stats
 *  - platform_code  = 主播 SphID
 *  - live_time      = 直播日期（DATE）
 *  - eff_live_duration_hour = 有效直播时长（小时）
 * 同主播同一天可能有多条记录，这里按 platform_code 聚合求和。
 * 返回：Map<sphId, 有效直播总时长>（无记录返回 0）
 */
export async function fetchLiveDurationMap(
  deps: WarehouseDeps,
  sphIds: string[],
  beijingDate: string,
): Promise<Map<string, number>> {
  try {
    return await queryLiveDurationMap(deps, sphIds, beijingDate);
  } catch (e) {
    deps.logger.error(
      `批量查询直播时长失败（宽松模式，返回空结果）：${e instanceof Error ? e.message : String(e)}`,
    );
    return new Map<string, number>();
  }
}

/**
 * 严格版：数仓连接不可用或查询失败时抛出异常。
 * 供考勤判定等「空结果会被误读为全员违约」的场景熔断使用。
 */
export async function fetchLiveDurationMapStrict(
  deps: WarehouseDeps,
  sphIds: string[],
  beijingDate: string,
): Promise<Map<string, number>> {
  return queryLiveDurationMap(deps, sphIds, beijingDate);
}

/**
 * 判定某个北京日期的直播数据是否**已写入数仓**（考勤判定的就绪闸门）。
 *
 * 判据（2026-09-29 只读实测确认）：
 *  1. 该表**按天追加、行随数据一起生成**——目标日未刷入时 `live_time = 目标日` **一行都没有**
 *     （实测：当天查不到当天的行，`MAX(live_time)` 只到昨天）；
 *  2. 但全表每天恒约 23614 行（全量主播快照，含大量零值行），**不能靠总行数判断是否刷新**；
 *  3. 正常日「有实播时长的主播数」稳定在 1150~1330，未刷完时会坍塌。
 *
 * 因此闸门 = 「该日有行」+「有实播的主播数达到量级」双条件：
 * 前者挡「整批未刷入」（否则照常判定会把全体误判为违约），后者挡「部分刷入/异常写入」。
 *
 * ⚠️ 查询异常一律返回 false：**宁可跳过本轮判定，也不误判违约**。跳过是安全的——
 * 平台触发器在 11-19 点每 30 分钟重试一次；即便全天都不就绪，次日判定时数据必然已到位。
 * 阈值可用 `EXTERNAL_LIVE_READY_MIN_ACTIVE` 覆盖（默认 300，远低于正常日基线，避免淡季误判）。
 */
export async function fetchIsDailyLiveDataReady(
  deps: WarehouseDeps,
  beijingDate: string,
  minActiveStreamers = Number(process.env.EXTERNAL_LIVE_READY_MIN_ACTIVE ?? '300'),
): Promise<boolean> {
  try {
    const pool = deps.pool;
    if (!pool) return false;
    const c = deps.config;
    const rows = (await deps.query(
      `SELECT COUNT(*) AS total_rows,
              SUM(CASE WHEN \`${c.liveDurationField}\` > 0 THEN 1 ELSE 0 END) AS active_count
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.liveTimeField}\` = ?`,
      [beijingDate],
    )) as Array<Record<string, unknown>>;
    const row = rows[0] ?? {};
    const total = Number(row.total_rows ?? 0);
    const active = Number(row.active_count ?? 0);

    if (total <= 0) {
      deps.logger.warn(
        `数仓就绪探测：${beijingDate} 一行都没有（整批未刷入），本轮判定应跳过`,
      );
      return false;
    }
    if (active < minActiveStreamers) {
      deps.logger.warn(
        `数仓就绪探测：${beijingDate} 有 ${total} 行但仅 ${active} 个主播有实播（阈值 ${minActiveStreamers}），疑似未刷完`,
      );
      return false;
    }
    return true;
  } catch (e) {
    deps.logger.warn(
      `数仓就绪探测失败（按未就绪处理、跳过本轮判定）：${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
}

async function queryLiveDurationMap(
  deps: WarehouseDeps,
  sphIds: string[],
  beijingDate: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (sphIds.length === 0) return result;
  const pool = deps.pool;
  if (!pool) {
    throw new Error('外部数仓连接不可用（MySQL 连接池未初始化）');
  }
  const c = deps.config;
  const ids = [...new Set(sphIds)];
  const placeholders = ids.map(() => '?').join(', ');
  // 仅统计「有效开播」记录；无效开播（effect_live='无效开播'）不计入时长，
  // 避免未来同主播同日多条记录时将无效记录误计为守约。
  const effectFilter = c.liveEffectField
    ? ` AND \`${c.liveEffectField}\` = '有效开播'`
    : '';
  const rows = await deps.query(
    `SELECT \`${c.livePlatformField}\` AS sph_id,
            SUM(\`${c.liveDurationField}\`) AS duration_hour
     FROM \`${c.liveDurationTable}\`
     WHERE \`${c.livePlatformField}\` IN (${placeholders})
       AND \`${c.liveTimeField}\` = ?${effectFilter}
     GROUP BY \`${c.livePlatformField}\``,
    [...ids, beijingDate],
  );
  const list = rows as Array<Record<string, unknown>>;
  for (const row of list) {
    const sphId = normalizeSphId(row.sph_id);
    const val = row.duration_hour;
    if (sphId) result.set(sphId, val == null ? 0 : Number(val));
  }
  return result;
}

/** 查询某主播在指定日期的有效直播时长（小时），复用批量聚合查询 */
export async function fetchLiveDuration(
  deps: WarehouseDeps,
  sphId: string,
  beijingDate: string,
): Promise<number> {
  const map = await fetchLiveDurationMap(deps, [sphId], beijingDate);
  return map.get(sphId) ?? 0;
}


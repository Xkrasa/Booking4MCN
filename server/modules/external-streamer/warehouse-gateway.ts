import type { Logger } from '@nestjs/common';
import mysql from 'mysql2/promise';

export interface WarehouseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  liveDurationTable: string;
  livePlatformField: string;
  liveTimeField: string;
  liveDurationField: string;
  liveEffectField: string;
  liveLevelField: string;
  liveRevenueField: string;
  liveDaysField: string;
  liveSignField: string;
  liveNicknameField: string;
  streamerListTable: string;
  streamerListOperatorField: string;
  streamerListNicknameField: string;
  streamerListSphIdField: string;
  streamerListGroupField: string;
  employeeDeptTable: string;
  employeeDeptTypeValues: string[];
  employeeCompanyNames: string[];
  employeeExcludedGroupNames: string[];
  scoreLevelWeight: number;
  scoreSignWeight: number;
  scoreDaysWeight: number;
  scoreKeepWeight: number;
}

export interface WarehouseQueryOptions {
  retries?: number;
  timeoutMs?: number;
}

/** LIKE 关键词通配符转义（\、%、_），避免用户输入被当作通配符放大匹配范围 */
export function escapeLikeKeyword(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 北京时间今天 YYYY-MM-DD */
export function beijingToday(): string {
  const beijing = new Date(Date.now() + 8 * 3600000);
  return `${beijing.getUTCFullYear()}-${String(beijing.getUTCMonth() + 1).padStart(2, '0')}-${String(beijing.getUTCDate()).padStart(2, '0')}`;
}

function readCommaSeparated(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 读取环境变量构造外部数仓配置（动态读取以兼容测试中修改 process.env） */
export function readWarehouseConfig(): WarehouseConfig {
  return {
    host: process.env.EXTERNAL_MYSQL_HOST ?? '',
    port: Number(process.env.EXTERNAL_MYSQL_PORT ?? '3306'),
    user: process.env.EXTERNAL_MYSQL_USER ?? '',
    password: process.env.EXTERNAL_MYSQL_PASSWORD ?? '',
    database: process.env.EXTERNAL_MYSQL_DATABASE ?? '',
    // 直播时长数据表（考勤自动判定用）
    liveDurationTable:
      process.env.EXTERNAL_LIVE_DURATION_TABLE ?? 'live_daily_stats',
    livePlatformField:
      process.env.EXTERNAL_LIVE_PLATFORM_FIELD ?? 'platform_code',
    liveTimeField: process.env.EXTERNAL_LIVE_TIME_FIELD ?? 'live_time',
    liveDurationField:
      process.env.EXTERNAL_LIVE_DURATION_FIELD ?? 'eff_live_duration_hour',
    liveEffectField: process.env.EXTERNAL_LIVE_EFFECT_FIELD ?? 'effect_live',
    // 主播实时评分维度字段（冲突抢占判定用）
    liveLevelField: process.env.EXTERNAL_LIVE_LEVEL_FIELD ?? 'anchor_level',
    // 流水口径：数仓 reward = 总流水（含礼物/公会房上麦/声麦），
    // total_reward 是分成后口径（约为流水一半），不得当流水统计
    liveRevenueField: process.env.EXTERNAL_LIVE_REVENUE_FIELD ?? 'reward',
    liveDaysField: process.env.EXTERNAL_LIVE_DAYS_FIELD ?? 'effect_day',
    liveSignField: process.env.EXTERNAL_LIVE_SIGN_FIELD ?? 'sign_status',
    liveNicknameField: process.env.EXTERNAL_LIVE_NICKNAME_FIELD ?? 'nick_name',
    // 主播列表来源表（预约搜索用；按日明细表去重取主播）
    // 数据源 live_daily_stats：nick_name=昵称, platform_code=SphID,
    //   operator_employee_name=运营姓名
    streamerListTable:
      process.env.EXTERNAL_STREAMER_LIST_TABLE ?? 'live_daily_stats',
    streamerListOperatorField:
      process.env.EXTERNAL_STREAMER_LIST_OPERATOR_FIELD ?? 'operator_employee_name',
    streamerListNicknameField:
      process.env.EXTERNAL_STREAMER_LIST_NICKNAME_FIELD ?? 'nick_name',
    streamerListSphIdField:
      process.env.EXTERNAL_STREAMER_LIST_SPHID_FIELD ?? 'platform_code',
    streamerListGroupField:
      process.env.EXTERNAL_STREAMER_LIST_GROUP_FIELD ?? 'group_department_name',
    // 员工组织架构维表（兜底尚未绑定正式主播的新运营/管培生/组长归属）
    employeeDeptTable:
      process.env.EXTERNAL_EMPLOYEE_DEPT_TABLE ?? 'employee_department',
    employeeDeptTypeValues: readCommaSeparated(
      process.env.EXTERNAL_EMPLOYEE_DEPT_TYPES,
    ),
    employeeCompanyNames: readCommaSeparated(
      process.env.EXTERNAL_EMPLOYEE_COMPANY_NAMES,
    ),
    employeeExcludedGroupNames: readCommaSeparated(
      process.env.EXTERNAL_EMPLOYEE_EXCLUDED_GROUPS,
    ),
    // 评分权重（流水 / 签约 / 稳定性 / 守约）依据《主播分级评分表》
    scoreLevelWeight: Number(process.env.EXTERNAL_SCORE_LEVEL_WEIGHT ?? '0.4'),
    scoreSignWeight: Number(process.env.EXTERNAL_SCORE_SIGN_WEIGHT ?? '0.3'),
    scoreDaysWeight: Number(process.env.EXTERNAL_SCORE_DAYS_WEIGHT ?? '0.15'),
    scoreKeepWeight: Number(process.env.EXTERNAL_SCORE_KEEP_WEIGHT ?? '0.15'),
  };
}

/**
 * 外部数仓（ByteHouse / ClickHouse MySQL 协议）基础设施网关：
 * 负责配置读取、懒加载连接池、优雅停机关闭、超时保护与指数退避重试。
 */
export class WarehouseGateway {
  private pool: mysql.Pool | null = null;

  constructor(private readonly logger: Logger) {}

  get config(): WarehouseConfig {
    return readWarehouseConfig();
  }

  get configured(): boolean {
    const c = this.config;
    return Boolean(c.host && c.user && c.database && c.streamerListTable);
  }

  getPool(): mysql.Pool | null {
    if (!this.configured) {
      this.logger.warn('未配置 EXTERNAL_MYSQL_* 环境变量，外部主播数据源不可用');
      return null;
    }
    if (!this.pool) {
      const c = this.config;
      this.pool = mysql.createPool({
        host: c.host,
        port: c.port,
        user: c.user,
        password: c.password,
        database: c.database,
        waitForConnections: true,
        connectionLimit: 15,
        queueLimit: 0,
        connectTimeout: 3000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        idleTimeout: 60000,
        maxIdle: 15,
      });
      this.logger.log(
        `外部主播数据源连接池已就绪：${c.host}:${c.port}/${c.database}（表 ${c.streamerListTable}）`,
      );
    }
    return this.pool;
  }

  /**
   * 优雅停机：归还数仓连接池的全部 socket。enableShutdownHooks 已开启（main.ts），
   * 不 end 的话 keepAlive 空闲连接会 hold 住事件循环，SIGTERM 后进程要等强杀才退出。
   */
  async destroy(): Promise<void> {
    if (!this.pool) return;
    const pool = this.pool;
    this.pool = null;
    await pool.end().catch((e: unknown) => {
      this.logger.warn(
        `外部数仓连接池关闭失败：${e instanceof Error ? e.message : String(e)}`,
      );
    });
  }

  /**
   * 带重试的查询：外部数据源偶发 ECONNRESET，重试 3 次（指数退避 200ms→400ms→800ms）。
   * 未配置连接池时在循环外立刻失败（0 次重试），避免无意义退避 1.4s 与告警刷屏。
   * opts.timeoutMs：查询级超时（默认 15s，防数仓建连成功但不响应导致池位悬挂）；显式传 0 可关闭。
   * opts.retries：覆盖默认重试次数（锁内传 0 避免退避拖住进程锁与事务）。
   */
  async queryWithRetry<T>(
    sql: string,
    params?: unknown[],
    opts?: WarehouseQueryOptions,
  ): Promise<T> {
    const pool = this.getPool();
    if (!pool) {
      throw new Error('外部数据源未配置');
    }

    const retries = opts?.retries ?? 3;
    const timeoutMs = opts?.timeoutMs ?? 15000;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      // race 的定时器必须清理：不清理则每次超时调用都留下悬挂 timer（高频路径成倍累积）
      let timeoutTimer: NodeJS.Timeout | undefined;
      try {
        let queryPromise: Promise<unknown> = pool.query(sql, params);
        if (timeoutMs && timeoutMs > 0) {
          queryPromise = Promise.race([
            queryPromise,
            new Promise((_, reject) => {
              timeoutTimer = setTimeout(
                () => reject(new Error(`查询超时（${timeoutMs}ms）`)),
                timeoutMs,
              );
            }),
          ]);
        }
        const [rows] = (await queryPromise) as [T];
        return rows;
      } catch (err) {
        lastErr = err;
        if (attempt < retries) {
          const delay = 200 * 2 ** attempt;
          this.logger.warn(
            `外部数据源查询失败（第${attempt + 1}次，${delay}ms 后重试）：${err instanceof Error ? err.message : String(err)}`,
          );
          await new Promise((r) => setTimeout(r, delay));
        }
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
      }
    }
    throw lastErr;
  }

  /** 数据源连通性诊断（脱敏，供排查） */
  getDiagnostics() {
    const c = this.config;
    return {
      configured: this.configured,
      host: c.host || '(未配置)',
      port: c.port,
      database: c.database || '(未配置)',
      streamerListTable: c.streamerListTable,
      streamerListOperatorField: c.streamerListOperatorField,
      streamerListNicknameField: c.streamerListNicknameField,
      streamerListSphIdField: c.streamerListSphIdField,
      connected: Boolean(this.pool),
    };
  }
}

/**
 * 本机中继的地址与封面 URL（ADR-0020）。
 *
 * **地址不是硬编码常量，而是可配置项**：中继跑在「打开页面的那台机器」上，
 * 换机器或换端口（中继的 `--port`）时必须能不改代码就换过去。
 * 默认 `http://127.0.0.1:8686`，实际取值由客户端从构建期变量读入后
 * 交给 `resolveRelayBase` 校验（`shared/` 不读环境变量：它同时被 server 编译）。
 *
 * 为什么地址只允许 `127.0.0.1`：`localhost` 是 Chrome 唯一给混合内容豁免的来源；
 * 换成局域网 IP 或域名就会撞真·混合内容（除非给每台机器装自签 CA，为一块屏不值），
 * 跨机更是永远看不到画面——这是设计结果，不是缺陷。
 *
 * 为什么封面用 `<img>` 而不是先 fetch `/status.json`：`<img>` 是 no-cors 资源加载，
 * 即使 fetch 被新版 Chrome 的 Private Network Access 预检拦住，图通常仍然能显示。
 * 图不在（该主播没在播 / 中继没起）就是 404 → 组件 onError 退回房间号水印。
 */
export const DEFAULT_RELAY_BASE = 'http://127.0.0.1:8686';

/**
 * 校验并归一化中继地址：只接受 `http://127.0.0.1[:端口]`，其余一律回落默认值。
 *
 * 回落而不是抛错：地址配错时大屏应当降级成「没有画面」，而不是整页白屏
 * （ADR-0020：媒体是可降级的外部依赖）。
 */
export function resolveRelayBase(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_RELAY_BASE;
  const candidate = trimmed.replace(/\/+$/, '');
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:') return DEFAULT_RELAY_BASE;
    if (url.hostname !== '127.0.0.1') return DEFAULT_RELAY_BASE;
    if (
      url.username ||
      url.password ||
      (url.pathname !== '/' && url.pathname !== '') ||
      url.search ||
      url.hash
    ) {
      return DEFAULT_RELAY_BASE;
    }
    return url.origin;
  } catch {
    return DEFAULT_RELAY_BASE;
  }
}

export interface RelayStatusResponse {
  health?: 'starting' | 'ok' | 'degraded' | 'stale';
  sessionState?: 'ok' | 'missing' | 'expired' | 'unknown';
  degraded?: string;
  generatedAt?: string;
  streams?: Array<{ sphId: string; hls: string }>;
}

export interface RelayHealth {
  state: 'ok' | 'starting' | 'degraded' | 'stale' | 'unknown';
  message: string | null;
}

/** 进程存在不等于画面可用；过期心跳和登录态都必须显式降级。 */
export function resolveRelayHealth(status: RelayStatusResponse): RelayHealth {
  if (status.health === 'ok') return { state: 'ok', message: null };
  if (status.health === 'stale') {
    return { state: 'stale', message: status.degraded || '画面源心跳过期' };
  }
  if (status.health === 'degraded') {
    return { state: 'degraded', message: status.degraded || '画面源不可用' };
  }
  if (status.health === 'starting') {
    return { state: 'starting', message: status.degraded || '画面源正在启动' };
  }
  return { state: 'unknown', message: '本机画面源版本过旧，无法判断健康状态' };
}

export function resolveRelayStream(status: RelayStatusResponse, sphId: string): boolean {
  return (
    resolveRelayHealth(status).state === 'ok' &&
    Boolean(status.streams?.some((stream) => stream.sphId === sphId && stream.hls))
  );
}

/** 中继对外暴露的三条路径（与本机中继项目的 `translate_path` 一一对应） */
export function relayPaths(sphId: string): { cover: string; hls: string } {
  const id = encodeURIComponent(sphId);
  return { cover: `/cover/${id}.jpg`, hls: `/live/${id}/index.m3u8` };
}

/** 封面刷新桶：中继每 180s 轮询一次，取 120s 一桶足够近，又不会每次渲染都重下 */
const COVER_BUCKET_MS = 120000;

export function relayCoverBucket(nowMs: number): number {
  return Math.floor(nowMs / COVER_BUCKET_MS);
}

/**
 * 绝对播放地址。base 由调用方从 `@/lib/live-wall-relay` 取（浏览器端），
 * 或在测试里直接传 `DEFAULT_RELAY_BASE`——这里不隐式依赖环境。
 */
export function relayHlsUrl(base: string, sphId: string): string {
  return `${base}${relayPaths(sphId).hls}`;
}

export function relayCoverUrl(
  base: string,
  sphId: string,
  bucket: number,
): string {
  return `${base}/cover/${encodeURIComponent(sphId)}.jpg?b=${bucket}`;
}

/* ============================================================
 * 探测失败的分档（ADR-0020：媒体可降级，但降级原因必须说清楚）
 * ============================================================ */

/**
 * 本机中继探测失败的三类原因。
 *
 * 为什么要分档：`fetch` 失败一律进同一个 catch，但三种原因的处置完全不同——
 * 超时是中继在忙、HTTP 错误是中继自己在报错、网络层失败才可能是「没起中继」。
 * 混成一句「中继未运行」会**断言一个没验证过的事实**，值班人按它去重启是白折腾。
 */
export type RelayProbeFailure = 'timeout' | 'network' | 'http';

export interface RelayProbeFailureCopy {
  headline: string;
  hint: string;
}

/**
 * 失败原因 → 给人看的一句话 + 下一步动作。
 *
 * `network` 一档刻意**不给定论**：它同时覆盖「中继没跑」与「浏览器拦掉了对 127.0.0.1 的
 * 请求」（新版 Chrome 的私网访问策略）。区分二者的可靠信号是**封面**——封面走 `<img>`
 * 的 no-cors 加载，不受 fetch 预检影响：封面色块能出，就说明中继其实在跑。
 */
export function describeRelayProbeFailure(
  failure: RelayProbeFailure | null,
): RelayProbeFailureCopy {
  switch (failure) {
    case 'timeout':
      return {
        headline: '本机画面源响应超时',
        hint: '中继多半正在给 ffmpeg 出片或已卡住：等 30 秒自动重试；仍不恢复就重启 relay.py。',
      };
    case 'http':
      return {
        headline: '本机画面源返回错误状态',
        hint: '中继在跑但自身报错：看它的控制台输出（常见是登录态失效或 ffmpeg 失败）。',
      };
    default:
      return {
        headline: '探测不到本机画面源（HTTP 请求失败）',
        hint:
          '两种可能：中继没在这台机器上运行；或浏览器拦掉了对 127.0.0.1 的请求（新版 Chrome 私网访问策略）。' +
          '若封面色块仍能显示，说明中继其实在跑，只是 HTTP 探测被拦。',
      };
  }
}

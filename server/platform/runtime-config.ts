const PUBLIC_SECRETS = new Set([
  'change-me-in-production',
  'mcn-booking-dev-jwt-secret-change-in-production',
]);
const PUBLIC_PASSWORDS = new Set([
  'admin123',
  'password',
  'changeme',
  'local-demo-password',
]);

export interface RuntimeConfig {
  databaseUrl: string;
  jwtSecret: string;
  port: number;
  uploadDir: string;
  corsOrigins: string[];
  trustProxy: boolean;
  cookieSecure: boolean;
}

/**
 * 解析会话 Cookie 的 Secure 属性：
 * 生产环境默认强制 Secure=true（fail-closed）；仅在显式配置
 * `ALLOW_INSECURE_HTTP_COOKIE=true` 时允许内网/本机纯 HTTP 试用，
 * 非生产环境始终为 false，确保登录与登出 clearCookie 属性一致。
 */
export function resolveCookieSecure(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== 'production') return false;
  return env.ALLOW_INSECURE_HTTP_COOKIE !== 'true';
}

function required(value: string | undefined, name: string): string {
  const normalized = value?.trim() ?? '';
  if (!normalized) throw new Error(`${name} 未配置`);
  return normalized;
}

export function parseRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const production = env.NODE_ENV === 'production';
  const jwtSecret = required(
    env.JWT_SECRET || (production ? undefined : 'mcn-booking-dev-jwt-secret-change-in-production'),
    'JWT_SECRET',
  );
  if (production && (jwtSecret.length < 32 || PUBLIC_SECRETS.has(jwtSecret))) {
    throw new Error('生产环境 JWT_SECRET 必须是至少 32 字符的非公开随机密钥');
  }

  const port = Number(env.SERVER_PORT || env.PORT || '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT 必须是 1 到 65535 之间的整数');
  }
  const poolMax = Number(env.DB_POOL_MAX || '20');
  if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 100) {
    throw new Error('DB_POOL_MAX 必须是 1 到 100 之间的整数');
  }

  const corsOrigins = (env.CORS_ORIGINS ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  for (const origin of corsOrigins) {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { throw new Error('CORS_ORIGINS 仅允许绝对 HTTP(S) Origin'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || origin === '*') {
      throw new Error('CORS_ORIGINS 仅允许精确 Origin，不允许通配符、路径、查询或用户信息');
    }
  }

  return {
    databaseUrl: required(
      env.DATABASE_URL ||
        (production ? undefined : 'postgres://postgres:postgres@localhost:5432/mcn_booking'),
      'DATABASE_URL',
    ),
    jwtSecret,
    port,
    uploadDir: env.UPLOAD_DIR?.trim() || 'uploads',
    corsOrigins,
    trustProxy: env.TRUST_PROXY === 'true',
    cookieSecure: resolveCookieSecure(env),
  };
}

export function assertInitialPasswordPolicy(env: NodeJS.ProcessEnv = process.env): string {
  const password =
    env.INIT_ADMIN_PASSWORD ||
    (env.NODE_ENV === 'production' ? '' : 'local-demo-password');
  if (password.length < 12 || (env.NODE_ENV === 'production' && PUBLIC_PASSWORDS.has(password))) {
    throw new Error('INIT_ADMIN_PASSWORD 必须至少 12 字符，且不能使用公开默认密码');
  }
  return password;
}

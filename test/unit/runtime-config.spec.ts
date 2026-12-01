import { assertInitialPasswordPolicy, parseRuntimeConfig } from '@server/platform/runtime-config';

const base = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:password@db.example.com/app',
  JWT_SECRET: 'a'.repeat(32),
  INIT_ADMIN_PASSWORD: 'b'.repeat(12),
};

describe('生产运行配置', () => {
  it.each(['change-me-in-production', 'mcn-booking-dev-jwt-secret-change-in-production', 'short'])(
    '拒绝公开或过短 JWT 密钥：%s',
    (secret) => expect(() => parseRuntimeConfig({ ...base, JWT_SECRET: secret })).toThrow('JWT_SECRET'),
  );

  it.each(['*', 'https://example.com/path', 'https://example.com/?x=1', 'https://user@example.com', 'file://example.com'])(
    '拒绝非精确 HTTP(S) Origin：%s',
    (origin) => expect(() => parseRuntimeConfig({ ...base, CORS_ORIGINS: origin })).toThrow('CORS_ORIGINS'),
  );

  it('接受精确 Origin 列表并保留端口', () => {
    expect(parseRuntimeConfig({ ...base, CORS_ORIGINS: 'https://example.com,http://localhost:5173' }).corsOrigins)
      .toEqual(['https://example.com', 'http://localhost:5173']);
  });

  it('仅显式 true 才信任第一跳代理', () => {
    expect(parseRuntimeConfig(base).trustProxy).toBe(false);
    expect(parseRuntimeConfig({ ...base, TRUST_PROXY: '1' }).trustProxy).toBe(false);
    expect(parseRuntimeConfig({ ...base, TRUST_PROXY: 'true' }).trustProxy).toBe(true);
  });

  it('生产缺少或弱初始管理员密码时拒绝启动', () => {
    expect(() => assertInitialPasswordPolicy({ ...base, INIT_ADMIN_PASSWORD: '' })).toThrow();
    expect(() => assertInitialPasswordPolicy({ ...base, INIT_ADMIN_PASSWORD: 'admin123' })).toThrow();
    expect(assertInitialPasswordPolicy(base)).toHaveLength(12);
  });
});

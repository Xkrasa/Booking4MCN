import {
  isSafeLoginRedirectUrl,
  isSessionExpiredError,
} from '@/lib/session-expired';

/**
 * 会话失效判定。
 *
 * 只把「401」与「403 + 网关 csrf 文案」当会话失效；业务域 403（无权限）不能弹
 * 「刷新页面重新登录」，否则用户会被引导去刷新一个本来就没有权限的页面。
 */
describe('isSessionExpiredError', () => {
  it('401 判为会话失效', () => {
    expect(isSessionExpiredError({ response: { status: 401 } })).toBe(true);
  });

  it('403 且响应体带 csrf 缺失文案判为会话失效（字符串体）', () => {
    expect(
      isSessionExpiredError({
        response: { status: 403, data: 'Forbidden，csrf token not found in cookie.' },
      }),
    ).toBe(true);
  });

  it('403 且响应体带 csrf 缺失文案判为会话失效（JSON 体）', () => {
    expect(
      isSessionExpiredError({
        response: { status: 403, data: { message: 'csrf token not found in cookie.' } },
      }),
    ).toBe(true);
  });

  it('业务域 403 不算会话失效', () => {
    expect(
      isSessionExpiredError({
        response: { status: 403, data: { message: '你不是该主播的责任运营' } },
      }),
    ).toBe(false);
  });

  it('网络错误、5xx、空错误都不算', () => {
    expect(isSessionExpiredError({ message: 'Network Error' })).toBe(false);
    expect(isSessionExpiredError({ response: { status: 500 } })).toBe(false);
    expect(isSessionExpiredError(undefined)).toBe(false);
  });
});

describe('isSafeLoginRedirectUrl — 校验 x-login-url 跳转目标', () => {
  it('允许同源及飞书可信 HTTPS 域名', () => {
    expect(
      isSafeLoginRedirectUrl('https://login.feishu.cn/accounts/page/login?app=1'),
    ).toBe(true);
    expect(
      isSafeLoginRedirectUrl('https://tenant.feishuapp.com/login'),
    ).toBe(true);
    expect(
      isSafeLoginRedirectUrl('/auth/login', 'https://app.example.com'),
    ).toBe(true);
    expect(
      isSafeLoginRedirectUrl('http://localhost:5173/login', 'http://localhost:5173'),
    ).toBe(true);
  });

  it('拒绝 javascript:/data:/非可信域名/明文 HTTP 外域', () => {
    expect(isSafeLoginRedirectUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeLoginRedirectUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeLoginRedirectUrl('https://evil.com/login')).toBe(false);
    expect(isSafeLoginRedirectUrl('https://sso.bytedance.com/login')).toBe(false);
    expect(isSafeLoginRedirectUrl('https://feishu.cn.evil.com/login')).toBe(false);
    expect(isSafeLoginRedirectUrl('http://login.feishu.cn/login')).toBe(false);
    expect(isSafeLoginRedirectUrl('https://user:pass@login.feishu.cn/login')).toBe(false);
    expect(isSafeLoginRedirectUrl('')).toBe(false);
  });
});

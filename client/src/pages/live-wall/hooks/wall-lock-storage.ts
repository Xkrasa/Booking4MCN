/**
 * 展示模式锁定的浏览器持久化（从 `use-wall-lock` 抽出）。
 *
 * 抽出的理由只有一条：hook 文件有 100 行上限，而这三段读写与 hook 的状态机无关，
 * 是纯 storage 适配。隐私模式或禁用 storage 时退化为「本次会话内有效」，不阻塞使用。
 */

export const LOCKED_KEY = 'live-wall:locked';
export const PIN_KEY = 'live-wall:pin';

export function readWallLockValue(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function writeWallLockValue(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // 写不进去也不该让页面挂掉
  }
}

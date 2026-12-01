import { useCallback, useEffect, useState } from 'react';
import {
  LOCKED_KEY,
  PIN_KEY,
  readWallLockValue,
  writeWallLockValue,
} from './wall-lock-storage';

/**
 * 大屏的「展示模式锁定」。
 *
 * 这不是安全边界，必须说清楚：锁定只挡住**误触与顺手切页**（隐藏「返回排班总览」、
 * 拦浏览器后退、关页面前确认），拦不住知道按 F12 的人。真正的边界在账号权限——挂屏机
 * 应该用负责人/组长（`branch_viewer`/`team_leader`，只读）而不是管理员。
 *
 * 状态按浏览器持久化：刷新、断电重启后仍然是锁着的，否则「重启电脑就解锁」等于没锁。
 */

/** 解锁码固定 4 位数字：够表达意图，又不至于让人记不住 */
export const PIN_LENGTH = 4;

export function isValidPin(pin: string): boolean {
  return new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin);
}

export interface WallLock {
  locked: boolean;
  /** 是否已经设过解锁码（没设过就先让他设一个） */
  hasPin: boolean;
  /** 锁定；没设过码时用传入的 pin 作为新码 */
  lock: (pin: string) => boolean;
  /** 解锁；码不对返回 false */
  unlock: (pin: string) => boolean;
}

export function useWallLock(): WallLock {
  const [locked, setLocked] = useState(() => readWallLockValue(LOCKED_KEY) === '1');
  const [pin, setPin] = useState(() => readWallLockValue(PIN_KEY));

  const lock = useCallback(
    (nextPin: string) => {
      if (!isValidPin(nextPin)) return false;
      setPin(nextPin);
      writeWallLockValue(PIN_KEY, nextPin);
      setLocked(true);
      writeWallLockValue(LOCKED_KEY, '1');
      return true;
    },
    [],
  );

  const unlock = useCallback(
    (candidate: string) => {
      if (!isValidPin(candidate) || candidate !== pin) return false;
      setLocked(false);
      writeWallLockValue(LOCKED_KEY, '');
      return true;
    },
    [pin],
  );

  // 锁着的时候：拦后退、关页面前确认
  useEffect(() => {
    if (!locked) return;

    const onPopState = () => {
      // 「已经后退了」才收到 popstate，所以要再推一条回去，让 URL 停在 /live-wall
      window.history.pushState(null, '', window.location.href);
    };
    window.history.pushState(null, '', window.location.href);
    window.addEventListener('popstate', onPopState);

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [locked]);

  return { locked, hasPin: Boolean(pin), lock, unlock };
}

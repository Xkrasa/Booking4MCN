import { useEffect, useState } from 'react';

/** 延迟 `delayMs` 毫秒后同步最新值；常用于搜索与表单输入防抖。 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

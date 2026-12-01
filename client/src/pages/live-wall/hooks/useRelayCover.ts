import { useEffect, useState } from 'react';

/**
 * 中继封面的静默探测。
 *
 * 直接给真实 `<img>` 挂中继地址时，封面不存在（主播没在播 / 中继没起 / 预约是占位主播）
 * 就是一次资源加载失败：`<img>` 的 error 不冒泡但开发态错误浮层用捕获阶段监听 window，
 * 会把它当未捕获异常整屏报错。换探针元素：脱离文档树的 `Image` 没有祖先链，
 * 404 只在探针自身派发 error，到不了 window；确认存在后再交给真实 `<img>`，
 * 命中的是同一个 URL，走浏览器缓存不会重复下载。
 *
 * 返回 null 表示这一桶（`?b=` 变化）封面不可用，调用方退回房间号水印。
 */
export function useRelayCover(url: string | null): string | null {
  const [readySrc, setReadySrc] = useState<string | null>(null);

  useEffect(() => {
    if (!url) {
      setReadySrc(null);
      return;
    }

    // 仅刷新桶参数 `?b=` 变化时先保留同主播上一帧封面，避免每 120s 换桶瞬间闪回水印
    const nextBase = url.split('?')[0];
    setReadySrc((prev) => (prev && prev.split('?')[0] === nextBase ? prev : null));

    const probe = new window.Image();
    let cancelled = false;

    probe.onload = () => {
      if (!cancelled) setReadySrc(url);
    };
    probe.onerror = () => {
      if (!cancelled) setReadySrc(null);
    };
    probe.src = url;

    return () => {
      cancelled = true;
      probe.onload = null;
      probe.onerror = null;
    };
  }, [url]);

  return readySrc;
}

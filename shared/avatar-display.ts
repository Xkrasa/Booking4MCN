export type AvatarDisplayState =
  | { kind: 'image'; src: string; initial: string }
  | { kind: 'initial'; initial: string };

/**
 * 提取用户头像兜底首字（取显示名去除首尾空白后的首字符，字母转大写；空串返回 '?'）。
 */
export function getAvatarInitial(name?: string | null): string {
  const first = (name ?? '').trim().charAt(0);
  return first ? first.toUpperCase() : '?';
}

/**
 * 统一解析头像展示形态：仅在非空 URL 时走图片，否则降级为姓名首字，
 * 避免给 `<img src="">` 传入空字符串触发破图图标与 React 告警。
 */
export function resolveAvatarDisplay(
  src: string | null | undefined,
  name?: string | null,
): AvatarDisplayState {
  const initial = getAvatarInitial(name);
  const trimmed = src?.trim();
  if (trimmed) {
    return { kind: 'image', src: trimmed, initial };
  }
  return { kind: 'initial', initial };
}

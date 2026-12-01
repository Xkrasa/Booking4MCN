const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 校验字符串是否为标准 UUID 形态（用于路径参数进入 uuid 列前的防御） */
export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

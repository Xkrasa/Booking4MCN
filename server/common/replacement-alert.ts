import { parseNameList } from '@shared/user-profile';

/**
 * 置换警报管理员接收人统一解析。
 *
 * 开源版不内置默认接收人，由环境变量 REPLACEMENT_ALERT_RECEIVERS 配置（逗号分隔 userId）；
 * 置为空字符串或未设置时不发送管理员置换通知。
 */
export const DEFAULT_REPLACEMENT_ALERT_RECEIVERS: string[] = [];

/** 合并解析：env 覆盖，未设置用空列表 */
export function resolveReplacementAlertReceivers(): string[] {
  return parseNameList(
    process.env.REPLACEMENT_ALERT_RECEIVERS,
    DEFAULT_REPLACEMENT_ALERT_RECEIVERS,
  );
}

import { Injectable } from '@nestjs/common';

/** 通知收件人解析结果 */
export interface ResolvedStaffOpenId {
  openId: string | null;
  source: 'roster' | 'fallback';
}

/**
 * 调试通知收件人 open_id 解析。
 *
 * 直接读取名册 `staff.open_id`（须为本飞书自建应用视角的 `ou_` 值）；
 * 未配置时返回 `null`，由调用方记录告警并走管理员兜底。
 */
@Injectable()
export class FeishuOpenIdResolver {
  async resolveStaffOpenId(staff: {
    name: string;
    userId: string;
    openId: string | null;
  }): Promise<ResolvedStaffOpenId> {
    const openId = staff.openId?.trim() || null;
    return {
      openId,
      source: openId ? 'roster' : 'fallback',
    };
  }
}

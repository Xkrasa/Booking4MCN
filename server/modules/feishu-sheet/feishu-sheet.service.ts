import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { describeFeishuFailure } from './feishu-error-detail';

/**
 * 飞书 OpenAPI 消息发送 Service
 *
 * 通过自建应用 app_id/app_secret 获取 tenant_access_token 后，
 * 调用飞书 IM OpenAPI 向指定 open_id 发送文本消息。
 *
 * 环境变量：
 *   FEISHU_APP_ID       自建应用 App ID（可选，未配置时跳过飞书文本投递）
 *   FEISHU_APP_SECRET   自建应用 App Secret（可选）
 */
@Injectable()
export class FeishuSheetService {
  private readonly logger = new Logger(FeishuSheetService.name);

  private tokenCache: { token: string; expireAt: number } | null = null;

  private get appId(): string | undefined {
    return process.env.FEISHU_APP_ID;
  }

  private get appSecret(): string | undefined {
    return process.env.FEISHU_APP_SECRET;
  }

  /**
   * 飞书集成配置诊断（脱敏，用于排查线上环境变量是否生效）
   */
  getDiagnostics(): Record<string, unknown> {
    return {
      hasAppId: !!this.appId,
      hasAppSecret: !!this.appSecret,
      hasAdminUserIds: !!process.env.ADMIN_USER_IDS,
      sampleKeys: Object.keys(process.env)
        .filter((k) => /FEISHU|ADMIN/i.test(k))
        .slice(0, 20),
    };
  }

  /**
   * 获取 tenant_access_token（带缓存，有效期 2 小时内复用）
   */
  private async getAccessToken(): Promise<string> {
    if (this.tokenCache && this.tokenCache.expireAt > Date.now() + 60000) {
      return this.tokenCache.token;
    }

    const appId = this.appId;
    const appSecret = this.appSecret;
    if (!appId || !appSecret) {
      throw new Error('未配置 FEISHU_APP_ID / FEISHU_APP_SECRET');
    }

    const { data } = await axios.post(
      'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
      { app_id: appId, app_secret: appSecret },
      {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        // axios 默认无超时：token 挂在黑洞连接上会停摆整个 outbox 投递管线
        timeout: 15000,
      },
    );

    if (data.code !== 0 || !data.tenant_access_token) {
      throw new Error(`获取飞书 token 失败: ${data.code} ${data.msg}`);
    }

    this.tokenCache = {
      token: data.tenant_access_token,
      expireAt: Date.now() + (data.expire ?? 7200) * 1000,
    };
    return data.tenant_access_token;
  }

  /**
   * 发送飞书文本消息给指定用户（open_id 列表）
   *
   * 依赖自建应用开通 IM 权限（im:message:send_as_bot）。
   * ⚠️ 这里的 open_id 必须是「自建应用视角」的 open_id，否则会报
   *    99992361 open_id cross app。其它应用查到的 open_id 不能用。
   *    正确来源：用本应用 tenant_access_token 调 contact/v3/users/batch_get_id
   *    （依赖 contact:user.id:readonly）按邮箱兑换出的 ou_ 值。
   * 逐个发送并收集失败项（不整体抛错），供调用方记录补偿。
   *
   * @param openIds 接收人 open_id 列表（必须是本应用视角）
   * @param text    文本内容
   * @returns 失败明细（openId -> 错误信息）
   */
  async sendTextMessagesToUsers(
    openIds: string[],
    text: string,
  ): Promise<Array<{ openId: string; error: string }>> {
    const failures: Array<{ openId: string; error: string }> = [];
    const ids = [...new Set(openIds.filter(Boolean))];
    if (ids.length === 0) return failures;

    const token = await this.getAccessToken();
    for (const openId of ids) {
      try {
        const { data } = await axios.post(
          'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id',
          {
            receive_id: openId,
            msg_type: 'text',
            content: JSON.stringify({ text }),
          },
          {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              Authorization: `Bearer ${token}`,
            },
            timeout: 15000,
          },
        );
        if (data.code !== 0) {
          failures.push({ openId, error: `code=${Number.isInteger(data.code) ? data.code : 'unknown'}` });
        }
      } catch (error) {
        failures.push({
          openId,
          error: describeFeishuFailure(error),
        });
      }
    }
    return failures;
  }
}

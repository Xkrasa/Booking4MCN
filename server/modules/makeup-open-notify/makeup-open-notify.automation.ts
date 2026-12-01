import { Logger } from '@nestjs/common';
import { Automation, BindTrigger } from '@server/platform';
import { getAppPublicUrl } from '@server/common/app-url';
import { FeishuSheetService } from '@server/modules/feishu-sheet/feishu-sheet.service';
import { summarizeFeishuFailures } from '@server/modules/feishu-sheet/feishu-error-detail';
import { OPERATOR_LIST } from '@server/common/operator-notify';

/**
 * 每周五 17:00 妆造预约开放提醒
 *
 * 触发名（平台 cron 触发器，Asia/Shanghai）：
 *   weekly_makeup_open_remind  →  cron 0 17 * * 5
 *
 * 发送内容：「您好，下周的妆造预约已开放」给运营名单（含应用链接）。
 * 妆造预约由运营发起，因此开放提醒推送给运营而非化妆师。
 * 依赖自建应用开通 IM 发消息权限（im:message:send_as_bot）。
 *
 * 注意：接收人 open_id 必须是「自建应用视角」的（用本应用 token 调
 * contact/v3/users/batch_get_id 按邮箱兑换），其它应用查到的 open_id 会报
 * 99992361 open_id cross app。
 */
@Automation()
export class MakeupOpenNotifyAutomationService {
  private readonly logger = new Logger(MakeupOpenNotifyAutomationService.name);

  /** 运营名单：唯一来源见 operator-notify.ts 的 OPERATOR_LIST（此处直接引用，不维护副本） */
  private readonly OPERATORS: typeof OPERATOR_LIST = OPERATOR_LIST;

  /** 应用链接：飞书会自动识别为可点击链接 */
  private get APP_URL(): string {
    return getAppPublicUrl();
  }

  private readonly MESSAGE_TEXT = `您好，下周的妆造预约已开放\n直播间预约系统：${this.APP_URL}`;

  constructor(private readonly feishuSheetService: FeishuSheetService) {}

  @BindTrigger('weekly_makeup_open_remind')
  async remindOperators() {
    this.logger.log(`开始执行每周五妆造预约开放提醒（共 ${this.OPERATORS.length} 位运营）`);
    try {
      const openIds = this.OPERATORS.map((o) => o.openId);
      const failures = await this.feishuSheetService.sendTextMessagesToUsers(
        openIds,
        this.MESSAGE_TEXT,
      );
      const successCount = openIds.length - failures.length;
      if (failures.length > 0) {
        this.logger.warn(
          `妆造预约开放提醒部分失败：成功 ${successCount}/${openIds.length}，失败错误码 ${summarizeFeishuFailures(failures)}`,
        );
      } else {
        this.logger.log(`妆造预约开放提醒发送完成：成功 ${successCount}/${openIds.length}`);
      }
    } catch (error) {
      this.logger.error(
        '妆造预约开放提醒执行失败',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}

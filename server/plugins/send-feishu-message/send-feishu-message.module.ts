import { Module } from '@nestjs/common';
import { SendFeishuMessageHelper } from './send-feishu-message.helper';

/**
 * 飞书消息通知能力模块 — 统一注册并导出 SendFeishuMessageHelper，
 * 业务模块（直播预约/化妆预约/排班总览）通过 imports 引用，
 * 避免同一 provider 在多处 providers 数组重复注册产生多个实例。
 */
@Module({
  providers: [SendFeishuMessageHelper],
  exports: [SendFeishuMessageHelper],
})
export class SendFeishuMessageModule {}

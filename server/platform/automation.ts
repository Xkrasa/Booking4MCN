import { Injectable, SetMetadata } from '@nestjs/common';

export const AUTOMATION_TRIGGER_KEY = 'automation_trigger';

/** 开源版自动化服务装饰器（等价于 @Injectable()） */
export const Automation = (): ClassDecorator => Injectable();

/** 记录触发器名称元数据（与 @Cron 或外部调度器解耦） */
export const BindTrigger = (triggerName: string): MethodDecorator =>
  SetMetadata(AUTOMATION_TRIGGER_KEY, triggerName);

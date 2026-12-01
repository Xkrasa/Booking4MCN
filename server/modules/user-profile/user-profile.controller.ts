import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { NeedLogin } from '@server/platform';

import { buildUserProfile } from '@server/common/roles';
import { StaffRegistryService } from '@server/modules/staff/staff-registry.service';

@Controller('api/me')
export class UserProfileController {
  constructor(private readonly staffRegistry: StaffRegistryService) {}

  /**
   * 当前用户档案（前端启动时必调）。
   *
   * 这里同时承担**登录自动登记**：用户第一次出现时写入名册与默认 `operator` 角色。
   * 选这个端点而不是全局中间件，是因为前端在渲染任何角色相关入口之前一定会先取它
   * （`useMyUserProfile` 的 `enabled: Boolean(user_id)`），而它本身又需要最新角色，
   * 于是「登记 → 出参」天然在同一次请求里完成，不会出现「首屏拿到空角色、刷新才正常」。
   *
   * `ensureRegistered` **不会**因为写失败而抛错（见其实现），所以它不会让登录失败。
   */
  @NeedLogin()
  @Get('profile')
  async getProfile(@Req() req: Request) {
    const userId = req.userContext?.userId?.trim() ?? '';
    const userName = req.userContext?.userName?.trim() ?? '';

    await this.staffRegistry.ensureRegistered(userId, userName);

    return buildUserProfile(userId, userName);
  }
}

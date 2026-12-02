import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { eq, or } from 'drizzle-orm';
import { IsNotEmpty, IsString } from 'class-validator';
import {
  AUTH_COOKIE_NAME,
  DRIZZLE_DATABASE,
  resolveCookieSecure,
  signJwt,
  verifyPasswordAsync,
  type PostgresJsDatabase,
} from '@server/platform';
import { localAccount } from '@server/database/schema';
import { StaffRegistryService } from '@server/modules/staff/staff-registry.service';
import { LoginThrottleService } from './login-throttle.service';

export class LoginDto {
  @IsString()
  @IsNotEmpty({ message: '请输入账号或邮箱' })
  username!: string;

  @IsString()
  @IsNotEmpty({ message: '请输入密码' })
  password!: string;
}

@Controller('api/auth')
export class LocalAuthController {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly staffRegistry: StaffRegistryService,
    private readonly throttle: LoginThrottleService,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
  ) {
    const accountKey = dto.username.trim();
    const normalizedAccountKey = accountKey.toLowerCase();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    this.throttle.assertAllowed(ip, accountKey);
    const rows = await this.db
      .select()
      .from(localAccount)
      .where(
        or(
          eq(localAccount.username, accountKey),
          eq(localAccount.email, normalizedAccountKey),
        ),
      )
      .limit(1);

    const account = rows[0];
    if (!account || account.status !== 'active' || !(await verifyPasswordAsync(dto.password, account.passwordHash))) {
      this.throttle.failed(ip, accountKey);
      throw new UnauthorizedException('账号或密码错误');
    }
    this.throttle.succeeded(ip, accountKey);

    await this.staffRegistry.ensureRegistered(
      account.userId,
      account.displayName,
    );

    const token = signJwt({
      sub: account.userId,
      name: account.displayName,
      email: account.email ?? undefined,
      sessionVersion: account.sessionVersion,
    });

    res.cookie(AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: resolveCookieSecure(),
      path: '/',
      maxAge: 7 * 24 * 3600 * 1000,
    });

    return {
      user: {
        user_id: account.userId,
        name: account.displayName,
        email: account.email ?? '',
        avatar: '',
      },
    };
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(AUTH_COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: resolveCookieSecure(),
    });
    return { success: true };
  }

  @Get('me')
  me(@Req() req: Request) {
    const userId = req.userContext?.userId?.trim() ?? '';
    if (!userId) {
      return { authenticated: false, user: null };
    }
    return {
      authenticated: true,
      user: {
        user_id: userId,
        name: req.userContext?.userName?.trim() ?? '',
        email: req.userContext?.email ?? '',
        avatar: '',
      },
    };
  }
}

import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { asc, eq, or, sql } from 'drizzle-orm';
import { extractPostgresErrorCode } from '@server/common/utils/postgres-error';
import { randomUUID } from 'node:crypto';
import { DRIZZLE_DATABASE, hashPasswordAsync, verifyPasswordAsync, type PostgresJsDatabase } from '@server/platform';
import { localAccount } from '@server/database/schema';
import { AuditService } from '@server/modules/audit/audit.service';

export function assertPasswordStrength(password: string): void {
  if (password.length < 12 || password.length > 128) {
    throw new BadRequestException('密码长度须为 12 到 128 个字符');
  }
}

@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly audit: AuditService,
  ) {}

  async list() {
    return this.db.select({
      userId: localAccount.userId,
      username: localAccount.username,
      email: localAccount.email,
      displayName: localAccount.displayName,
      status: localAccount.status,
      createdAt: localAccount.createdAt,
      updatedAt: localAccount.updatedAt,
    }).from(localAccount).orderBy(asc(localAccount.username));
  }

  async create(input: { username: string; email?: string; displayName: string; password: string }, actorId: string, actorName: string) {
    assertPasswordStrength(input.password);
    const username = input.username.trim();
    const displayName = input.displayName.trim();
    const email = input.email?.trim().toLowerCase() || null;
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) throw new BadRequestException('账号须为 3-64 位字母、数字、点、下划线或连字符');
    if (!displayName || displayName.length > 100) throw new BadRequestException('姓名不能为空且不超过 100 字符');
    if (email) {
      const duplicates = await this.db.select({ userId: localAccount.userId }).from(localAccount)
        .where(or(eq(localAccount.username, username), sql`lower(${localAccount.email}) = ${email}`)).limit(1);
      if (duplicates.length > 0) throw new ConflictException('账号或邮箱已存在');
    } else {
      const duplicates = await this.db.select({ userId: localAccount.userId }).from(localAccount)
        .where(eq(localAccount.username, username)).limit(1);
      if (duplicates.length > 0) throw new ConflictException('账号或邮箱已存在');
    }
    const userId = randomUUID();
    try {
      const [account] = await this.db.insert(localAccount).values({
        userId, username, email, displayName,
        passwordHash: await hashPasswordAsync(input.password), status: 'active',
      }).returning({ userId: localAccount.userId, username: localAccount.username, displayName: localAccount.displayName });
      this.logger.log(`创建本地账号 user=${account.userId}`);
      await this.audit.record({ bookingId: account.userId, actorId, actorName, action: 'account.create', afterState: { username: account.username, displayName: account.displayName } });
      return account;
    } catch (error) {
      if (extractPostgresErrorCode(error) === '23505') throw new ConflictException('账号或邮箱已存在');
      throw error;
    }
  }

  async setStatus(userId: string, status: 'active' | 'disabled', actorId: string, actorName: string) {
    const [account] = await this.db.update(localAccount).set({
      status, sessionVersion: this.incrementSessionVersion(), updatedAt: new Date(),
    }).where(eq(localAccount.userId, userId)).returning({ userId: localAccount.userId, status: localAccount.status });
    if (!account) throw new NotFoundException('账号不存在');
    this.logger.log(`变更账号状态 user=${userId} status=${status}`);
    await this.audit.record({ bookingId: userId, actorId, actorName, action: 'account.status.change', afterState: { status } });
    return account;
  }

  async resetPassword(userId: string, password: string, actorId: string, actorName: string) {
    assertPasswordStrength(password);
    const [account] = await this.db.update(localAccount).set({
      passwordHash: await hashPasswordAsync(password),
      sessionVersion: this.incrementSessionVersion(), updatedAt: new Date(),
    }).where(eq(localAccount.userId, userId)).returning({ userId: localAccount.userId });
    if (!account) throw new NotFoundException('账号不存在');
    this.logger.log(`管理员重置账号密码 user=${userId}`);
    await this.audit.record({ bookingId: userId, actorId, actorName, action: 'account.password.reset' });
    return { success: true };
  }

  async changePassword(userId: string, userName: string, currentPassword: string, newPassword: string) {
    assertPasswordStrength(newPassword);
    const [account] = await this.db.select().from(localAccount).where(eq(localAccount.userId, userId)).limit(1);
    if (!account || account.status !== 'active' || !(await verifyPasswordAsync(currentPassword, account.passwordHash))) {
      throw new BadRequestException('当前密码不正确或账号不可用');
    }
    if (currentPassword === newPassword) throw new BadRequestException('新密码不能与当前密码相同');
    await this.db.update(localAccount).set({
      passwordHash: await hashPasswordAsync(newPassword),
      sessionVersion: this.incrementSessionVersion(), updatedAt: new Date(),
    }).where(eq(localAccount.userId, userId));
    this.logger.log(`用户修改密码 user=${userId}`);
    await this.audit.record({ bookingId: userId, actorId: userId, actorName: userName, action: 'account.password.change' });
    return { success: true };
  }

  async findActiveBySession(userId: string, sessionVersion?: number) {
    const [account] = await this.db.select({
      userId: localAccount.userId, displayName: localAccount.displayName, email: localAccount.email,
      status: localAccount.status, sessionVersion: localAccount.sessionVersion,
    }).from(localAccount).where(eq(localAccount.userId, userId)).limit(1);
    if (account?.status !== 'active') return null;
    if (!account || account.sessionVersion !== (sessionVersion ?? -1)) return null;
    return account;
  }


  private incrementSessionVersion() {
    return sql`${localAccount.sessionVersion} + 1` as unknown as number;
  }
}

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { asc, eq, inArray, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { extractPostgresErrorCode } from '@server/common/utils/postgres-error';
import {
  DRIZZLE_DATABASE,
  hashPasswordAsync,
  verifyPasswordAsync,
  type PostgresJsDatabase,
} from '@server/platform';
import { localAccount, staff, staffRole } from '@server/database/schema';
import { AuditService } from '@server/modules/audit/audit.service';
import { StaffRegistryService } from '@server/modules/staff/staff-registry.service';
import { StaffAdminService } from '@server/modules/staff/staff-admin.service';
import {
  ASSIGNABLE_ROLES,
  ROLES_REQUIRING_DOMAIN_CODE,
  type StaffStatus,
} from '@shared/staff';
import { isUserRole, type UserRole } from '@shared/user-profile';
import type {
  AccountListItem,
  AccountRoleSummary,
  AccountStatus,
  UpdateAccountStatusResult,
} from '@shared/account';

export function assertPasswordStrength(password: string): void {
  if (password.length < 12 || password.length > 128) {
    throw new BadRequestException('密码长度须为 12 到 128 个字符');
  }
}

export interface CreateAccountRoleInput {
  role: string;
  domainCode?: string;
}

interface NormalizedInitialRole {
  role: UserRole;
  domainCode: string | null;
}

function normalizeInitialRoles(
  roles: CreateAccountRoleInput[] | undefined,
): NormalizedInitialRole[] {
  if (!roles || roles.length === 0) return [];
  const byRole = new Map<UserRole, string | null>();
  for (const entry of roles) {
    if (!isUserRole(entry.role) || !ASSIGNABLE_ROLES.includes(entry.role)) {
      throw new BadRequestException(
        '仅允许分配可维护的业务角色，管理员权限须通过 ADMIN_USER_IDS 配置',
      );
    }
    const rawCode = (entry.domainCode ?? '').trim();
    if (rawCode.length > 64) {
      throw new BadRequestException('域内标识长度不能超过 64 个字符');
    }
    byRole.set(entry.role, rawCode || null);
  }
  return Array.from(byRole.entries()).map(([role, domainCode]) => ({
    role,
    domainCode:
      domainCode ??
      (ROLES_REQUIRING_DOMAIN_CODE.includes(role) ? randomUUID() : null),
  }));
}

function extractPostgresConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly audit: AuditService,
    private readonly staffRegistry: StaffRegistryService,
    private readonly staffAdmin: StaffAdminService,
  ) {}

  async list(): Promise<AccountListItem[]> {
    const accounts = await this.db
      .select({
        userId: localAccount.userId,
        username: localAccount.username,
        email: localAccount.email,
        displayName: localAccount.displayName,
        status: localAccount.status,
        createdAt: localAccount.createdAt,
        updatedAt: localAccount.updatedAt,
      })
      .from(localAccount)
      .orderBy(asc(localAccount.username));

    if (accounts.length === 0) return [];

    const userIds = accounts.map((row) => row.userId);
    const staffRows = await this.db
      .select({
        id: staff.id,
        userId: staff.userId,
        status: staff.status,
      })
      .from(staff)
      .where(inArray(staff.userId, userIds));

    const staffIds = staffRows.map((row) => row.id);
    const roleRows =
      staffIds.length > 0
        ? await this.db
            .select({
              staffId: staffRole.staffId,
              role: staffRole.role,
              active: staffRole.active,
              domainCode: staffRole.domainCode,
            })
            .from(staffRole)
            .where(inArray(staffRole.staffId, staffIds))
        : [];

    const rolesByStaffId = new Map<string, AccountRoleSummary[]>();
    for (const row of roleRows) {
      if (!isUserRole(row.role)) continue;
      const list = rolesByStaffId.get(row.staffId) ?? [];
      list.push({
        role: row.role,
        active: row.active,
        domainCode: row.domainCode,
      });
      rolesByStaffId.set(row.staffId, list);
    }

    const staffByUserId = new Map(staffRows.map((row) => [row.userId, row]));

    return accounts.map((account) => {
      const staffMember = staffByUserId.get(account.userId);
      const staffStatus: StaffStatus | null = staffMember
        ? staffMember.status === 'disabled'
          ? 'disabled'
          : 'active'
        : null;
      return {
        userId: account.userId,
        username: account.username,
        email: account.email,
        displayName: account.displayName,
        status: (account.status === 'disabled' ? 'disabled' : 'active') as AccountStatus,
        staffId: staffMember?.id ?? null,
        staffStatus,
        roles: staffMember ? (rolesByStaffId.get(staffMember.id) ?? []) : [],
        createdAt:
          account.createdAt instanceof Date
            ? account.createdAt.toISOString()
            : String(account.createdAt),
        updatedAt:
          account.updatedAt instanceof Date
            ? account.updatedAt.toISOString()
            : String(account.updatedAt),
      };
    });
  }

  async create(
    input: {
      username: string;
      email?: string;
      displayName: string;
      password: string;
      initialRoles?: CreateAccountRoleInput[];
    },
    actorId: string,
    actorName: string,
  ) {
    assertPasswordStrength(input.password);
    const username = input.username.trim();
    const displayName = input.displayName.trim();
    const email = input.email?.trim().toLowerCase() || null;
    const normalizedRoles = normalizeInitialRoles(input.initialRoles);
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) {
      throw new BadRequestException('账号须为 3-64 位字母、数字、点、下划线或连字符');
    }
    if (!displayName || displayName.length > 100) {
      throw new BadRequestException('姓名不能为空且不超过 100 字符');
    }
    if (email) {
      const duplicates = await this.db
        .select({ userId: localAccount.userId })
        .from(localAccount)
        .where(
          or(
            eq(localAccount.username, username),
            sql`lower(${localAccount.email}) = ${email}`,
          ),
        )
        .limit(1);
      if (duplicates.length > 0) throw new ConflictException('账号或邮箱已存在');
    } else {
      const duplicates = await this.db
        .select({ userId: localAccount.userId })
        .from(localAccount)
        .where(eq(localAccount.username, username))
        .limit(1);
      if (duplicates.length > 0) throw new ConflictException('账号或邮箱已存在');
    }

    const userId = randomUUID();
    const passwordHash = await hashPasswordAsync(input.password);
    const now = new Date();
    const hasInitialRoles = normalizedRoles.length > 0;

    try {
      const account = await this.db.transaction(async (tx) => {
        const [createdAccount] = await tx
          .insert(localAccount)
          .values({
            userId,
            username,
            email,
            displayName,
            passwordHash,
            status: 'active',
          })
          .returning({
            userId: localAccount.userId,
            username: localAccount.username,
            displayName: localAccount.displayName,
          });

        const [createdStaff] = await tx
          .insert(staff)
          .values({
            userId,
            name: displayName,
            status: 'active',
            reviewedAt: hasInitialRoles ? now : null,
            updatedAt: now,
            updatedBy: actorId,
          })
          .onConflictDoNothing({ target: staff.userId })
          .returning({ id: staff.id });

        let staffId = createdStaff?.id;
        if (!staffId) {
          const [existingStaff] = await tx
            .select({ id: staff.id })
            .from(staff)
            .where(eq(staff.userId, userId))
            .limit(1);
          staffId = existingStaff?.id;
        }

        if (staffId) {
          if (hasInitialRoles) {
            for (const entry of normalizedRoles) {
              await tx.insert(staffRole).values({
                staffId,
                role: entry.role,
                active: true,
                domainCode: entry.domainCode,
                weekendRotation: false,
                updatedAt: now,
                updatedBy: actorId,
              });
            }
          } else {
            await tx
              .insert(staffRole)
              .values({
                staffId,
                role: 'operator',
                active: true,
              })
              .onConflictDoNothing({
                target: [staffRole.staffId, staffRole.role],
              });
          }
        }

        return createdAccount;
      });

      await this.staffRegistry.refresh();
      this.logger.log(`创建本地账号 user=${account.userId}`);
      await this.audit.record({
        bookingId: account.userId,
        actorId,
        actorName,
        action: 'account.create',
        afterState: {
          username: account.username,
          displayName: account.displayName,
          ...(hasInitialRoles
            ? { initialRoles: normalizedRoles.map((r) => r.role) }
            : {}),
        },
      });
      return account;
    } catch (error) {
      if (extractPostgresErrorCode(error) === '23505') {
        if (extractPostgresConstraint(error) === 'uq_staff_role_domain_code') {
          throw new ConflictException('该域内标识已被同一角色的其他成员占用');
        }
        throw new ConflictException('账号或邮箱已存在');
      }
      throw error;
    }
  }

  async setStatus(
    userId: string,
    status: AccountStatus,
    actorId: string,
    actorName: string,
    options?: { disableStaff?: boolean },
  ): Promise<UpdateAccountStatusResult> {
    const [account] = await this.db
      .update(localAccount)
      .set({
        status,
        sessionVersion: this.incrementSessionVersion(),
        updatedAt: new Date(),
      })
      .where(eq(localAccount.userId, userId))
      .returning({ userId: localAccount.userId, status: localAccount.status });
    if (!account) throw new NotFoundException('账号不存在');

    let staffDisabled = false;
    let releasedBookingCount = 0;
    if (status === 'disabled' && options?.disableStaff) {
      const [staffRow] = await this.db
        .select({ id: staff.id, status: staff.status })
        .from(staff)
        .where(eq(staff.userId, userId))
        .limit(1);
      if (staffRow && staffRow.status === 'active') {
        const res = await this.staffAdmin.setStaffStatus(
          staffRow.id,
          { status: 'disabled' },
          { userId: actorId, userName: actorName },
        );
        staffDisabled = true;
        releasedBookingCount = res.releasedBookingCount;
      }
    }

    this.logger.log(`变更账号状态 user=${userId} status=${status}`);
    await this.audit.record({
      bookingId: userId,
      actorId,
      actorName,
      action: 'account.status.change',
      afterState: {
        status,
        ...(staffDisabled ? { disableStaff: true, releasedBookingCount } : {}),
      },
    });
    const normalizedStatus: AccountStatus =
      account.status === 'disabled' ? 'disabled' : 'active';
    if (staffDisabled) {
      return {
        userId: account.userId,
        status: normalizedStatus,
        staffDisabled: true,
        releasedBookingCount,
      };
    }
    return { userId: account.userId, status: normalizedStatus };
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

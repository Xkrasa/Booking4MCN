import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Module, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  PlatformModule,
  POSTGRES_CLIENT,
  configureApp,
  hashPasswordAsync,
} from '@server/platform';
import { LocalAuthModule } from '@server/modules/auth/local-auth.module';
import { StaffModule } from '@server/modules/staff/staff.module';
import type { StaffListResponse } from '@shared/staff';
import {
  createSql,
  describeIntegration,
  requireIntegrationUrl,
  setupTestDatabase,
  truncateTables,
  type IntegrationSql,
} from './support/test-db';

/**
 * Issue 07：从真实空库开始的本地账号生命周期 HTTP 验收。
 *
 * 只有初始白名单管理员是测试夹具：真实部署由 seed 建立它。普通账号的创建、
 * 登录、名册登记、角色分配、禁用/启用、重置和自助改密全部通过生产控制器，
 * 并使用生产全局守卫、用户上下文中间件、ValidationPipe 与 PostgreSQL。
 */

const ADMIN_ID = 'it-account-admin';
const ADMIN_PASSWORD = 'Admin-Initial-Password-07';
const INITIAL_PASSWORD = 'User-Initial-Password-07';
const RESET_PASSWORD = 'Admin-Reset-Password-07';
const CHANGED_PASSWORD = 'User-Changed-Password-07';
const FINAL_PASSWORD = 'User-Final-Password-07';
const USERNAME = 'it.lifecycle.user';
const EMAIL = 'it.lifecycle@example.test';

const TABLES = [
  'booking_audit_log',
  'notification_outbox',
  'staff_role',
  'staff',
  'local_account',
] as const;

interface AccountResponse {
  userId: string;
  username: string;
  displayName: string;
}

interface LoginResponse {
  user: { user_id: string; name: string; email: string };
}

interface AuthResult {
  response: Response;
  body: LoginResponse;
  token: string;
}

@Module({ imports: [PlatformModule.forRoot(), LocalAuthModule, StaffModule] })
class AccountLifecycleTestModule {}

describeIntegration(
  '本地账号生命周期与旧会话撤销（真实 HTTP + PostgreSQL）',
  () => {
    jest.setTimeout(120_000);

    let sqlClient: IntegrationSql;
    let app: NestExpressApplication;
    let baseUrl: string;
    let admin: AuthResult;

    beforeAll(async () => {
      const databaseUrl = requireIntegrationUrl();
      process.env.DATABASE_URL = databaseUrl;
      process.env.JWT_SECRET = 'issue-07-integration-only-jwt-secret';
      process.env.NODE_ENV = 'test';
      process.env.ADMIN_USER_IDS = ADMIN_ID;
      process.env.UPLOAD_DIR = '.test-uploads';

      sqlClient = createSql(databaseUrl);
      await setupTestDatabase(sqlClient);
      await truncateTables(sqlClient, TABLES);

      const moduleRef = await Test.createTestingModule({
        imports: [AccountLifecycleTestModule],
        providers: [
          {
            provide: APP_PIPE,
            useFactory: () =>
              new ValidationPipe({
                transform: true,
                whitelist: true,
                forbidNonWhitelisted: false,
                forbidUnknownValues: true,
                transformOptions: { enableImplicitConversion: true },
              }),
          },
        ],
      }).compile();

      app = moduleRef.createNestApplication<NestExpressApplication>();
      await configureApp(app);
      await app.init();
      await app.listen(0, '127.0.0.1');
      const address = app.getHttpServer().address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;

      const dbPool = app.get<IntegrationSql>(POSTGRES_CLIENT, {
        strict: false,
      });
      await dbPool`
      insert into local_account
        (user_id, username, email, display_name, password_hash, status)
      values
        (${ADMIN_ID}, 'it.initial.admin', 'it.admin@example.test', '集成管理员',
         ${await hashPasswordAsync(ADMIN_PASSWORD)}, 'active')
    `;
      admin = await login('it.initial.admin', ADMIN_PASSWORD);
    });

    afterAll(async () => {
      if (app) await app.close();
      if (sqlClient) await sqlClient.end({ timeout: 5 });
    });

    async function request(
      path: string,
      options: {
        method?: string;
        body?: unknown;
        token?: string;
        cookie?: string;
      } = {},
    ): Promise<Response> {
      const headers: Record<string, string> = { connection: 'close' };
      if (options.body !== undefined)
        headers['content-type'] = 'application/json';
      if (options.token) headers.authorization = `Bearer ${options.token}`;
      if (options.cookie) headers.cookie = `mcn_session=${options.cookie}`;
      return fetch(`${baseUrl}${path}`, {
        method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    }

    async function login(
      username: string,
      password: string,
    ): Promise<AuthResult> {
      const response = await request('/api/auth/login', {
        body: { username, password },
      });
      const body = (await response.json()) as LoginResponse;
      const setCookie = response.headers.get('set-cookie') ?? '';
      const token = setCookie.match(/(?:^|;\s*)mcn_session=([^;]+)/)?.[1];
      expect(response.status).toBe(200);
      expect(token).toBeTruthy();
      return { response, body, token: decodeURIComponent(token!) };
    }

    async function expectLoginRejected(username: string, password: string) {
      const response = await request('/api/auth/login', {
        body: { username, password },
      });
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(text).not.toContain('password_hash');
      expect(text).not.toContain(password);
    }

    async function expectSessionRevoked(token: string) {
      const [bearer, cookie] = await Promise.all([
        request('/api/auth/accounts', { token }),
        request('/api/auth/accounts', { cookie: token }),
      ]);
      expect(bearer.status).toBe(401);
      expect(cookie.status).toBe(401);
    }

    async function accountVersion(userId: string): Promise<number> {
      const [row] = await sqlClient<{ session_version: number }[]>`
      select session_version from local_account where user_id = ${userId}
    `;
      return row.session_version;
    }

    async function auditActions(userId: string): Promise<string[]> {
      const rows = await sqlClient<{ action: string }[]>`
      select action from booking_audit_log
      where booking_id = ${userId}
      order by created_at, id
    `;
      return rows.map((row) => row.action);
    }

    it('创建 → 首登名册 → 角色分配 → 禁用/启用 → 重置 → 自助改密全链路撤销旧凭据', async () => {
      const createdResponse = await request('/api/auth/accounts', {
        token: admin.token,
        body: {
          username: USERNAME,
          email: EMAIL,
          displayName: '生命周期用户',
          password: INITIAL_PASSWORD,
        },
      });
      expect(createdResponse.status).toBe(201);
      const created = (await createdResponse.json()) as AccountResponse;
      expect(created).toEqual({
        userId: expect.any(String),
        username: USERNAME,
        displayName: '生命周期用户',
      });
      expect(created.userId).toMatch(/^[0-9a-f-]{36}$/);
      const userId = created.userId;
      expect(userId).not.toBe(USERNAME);
      expect(userId).not.toBe(EMAIL);
      expect(await accountVersion(userId)).toBe(0);

      // OPT-03：建号即同步登记到名册（默认 operator 且 reviewed_at 为 NULL）
      const beforeFirstLogin = await sqlClient<
        { id: string; user_id: string; reviewed_at: Date | null }[]
      >`select id, user_id, reviewed_at from staff where user_id = ${userId}`;
      expect(beforeFirstLogin).toHaveLength(1);
      expect(beforeFirstLogin[0].reviewed_at).toBeNull();

      const firstLogin = await login(USERNAME, INITIAL_PASSWORD);
      expect(firstLogin.body.user).toMatchObject({
        user_id: userId,
        name: '生命周期用户',
        email: EMAIL,
      });

      const staffAfterLogin = await sqlClient<
        { id: string; user_id: string; reviewed_at: Date | null }[]
      >`select id, user_id, reviewed_at from staff where user_id = ${userId}`;
      expect(staffAfterLogin).toHaveLength(1);
      expect(staffAfterLogin[0].id).toBe(beforeFirstLogin[0].id);
      expect(staffAfterLogin[0].reviewed_at).toBeNull();
      const staffId = staffAfterLogin[0].id;

      const rosterResponse = await request('/api/admin/staff', {
        token: admin.token,
      });
      expect(rosterResponse.status).toBe(200);
      const roster = (await rosterResponse.json()) as StaffListResponse;
      expect(roster.items.find((item) => item.userId === userId)).toMatchObject(
        {
          id: staffId,
          status: 'active',
          reviewedAt: null,
          roles: [{ role: 'operator', active: true }],
        },
      );

      // 走既有角色管理接口，而不是直接插 staff_role。
      const roleResponse = await request(`/api/admin/staff/${staffId}/roles`, {
        method: 'PUT',
        token: admin.token,
        body: { role: 'makeup_artist', active: true },
      });
      expect(roleResponse.status).toBe(200);
      const assignedRoles = await sqlClient<
        { role: string; active: boolean; updated_by: string }[]
      >`
      select role, active, _updated_by as updated_by from staff_role
      where staff_id = ${staffId} and role = 'makeup_artist'
    `;
      expect(assignedRoles).toEqual([
        { role: 'makeup_artist', active: true, updated_by: ADMIN_ID },
      ]);

      const disableResponse = await request(
        `/api/auth/accounts/${userId}/status`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { status: 'disabled' },
        },
      );
      expect(disableResponse.status).toBe(200);
      expect(await accountVersion(userId)).toBe(1);
      await expectSessionRevoked(firstLogin.token);
      await expectLoginRejected(USERNAME, INITIAL_PASSWORD);
      await expectLoginRejected(EMAIL, INITIAL_PASSWORD);

      const enableResponse = await request(
        `/api/auth/accounts/${userId}/status`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { status: 'active' },
        },
      );
      expect(enableResponse.status).toBe(200);
      expect(await accountVersion(userId)).toBe(2);
      await expectSessionRevoked(firstLogin.token);

      const afterEnable = await login(USERNAME, INITIAL_PASSWORD);
      const resetResponse = await request(
        `/api/auth/accounts/${userId}/reset-password`,
        {
          token: admin.token,
          body: { password: RESET_PASSWORD },
        },
      );
      expect(resetResponse.status).toBe(201);
      expect(await accountVersion(userId)).toBe(3);
      await expectSessionRevoked(afterEnable.token);
      await expectLoginRejected(USERNAME, INITIAL_PASSWORD);
      const afterReset = await login(EMAIL, RESET_PASSWORD);

      const changeResponse = await request('/api/auth/change-password', {
        token: afterReset.token,
        body: {
          currentPassword: RESET_PASSWORD,
          newPassword: CHANGED_PASSWORD,
        },
      });
      expect(changeResponse.status).toBe(201);
      expect(await accountVersion(userId)).toBe(4);
      await expectSessionRevoked(afterReset.token);
      await expectLoginRejected(USERNAME, RESET_PASSWORD);
      const afterChange = await login(USERNAME, CHANGED_PASSWORD);

      // Cookie 会话也走同一撤销路径，避免只证明 Bearer。
      const cookieChangeResponse = await request('/api/auth/change-password', {
        cookie: afterChange.token,
        body: {
          currentPassword: CHANGED_PASSWORD,
          newPassword: FINAL_PASSWORD,
        },
      });
      expect(cookieChangeResponse.status).toBe(201);
      expect(await accountVersion(userId)).toBe(5);
      await expectSessionRevoked(afterChange.token);
      await expectLoginRejected(USERNAME, CHANGED_PASSWORD);
      const finalLogin = await login(USERNAME, FINAL_PASSWORD);
      expect(finalLogin.body.user.user_id).toBe(userId);

      const audits = await auditActions(userId);
      expect(audits).toEqual(
        expect.arrayContaining([
          'account.create',
          'account.status.change',
          'account.password.reset',
          'account.password.change',
        ]),
      );
      expect(
        audits.filter((action) => action === 'account.status.change'),
      ).toHaveLength(2);
      expect(
        audits.filter((action) => action === 'account.password.change'),
      ).toHaveLength(2);
      const auditRows = await sqlClient<
        { actor_id: string; action: string; raw: string }[]
      >`
      select actor_id, action, (coalesce(before_state::text, '') || ' ' || coalesce(after_state::text, '') || ' ' || coalesce(reason, '')) as raw
      from booking_audit_log where booking_id = ${userId}
    `;
      expect(
        auditRows.find((row) => row.action === 'account.create')?.actor_id,
      ).toBe(ADMIN_ID);
      for (const row of auditRows) {
        for (const secret of [
          INITIAL_PASSWORD,
          RESET_PASSWORD,
          CHANGED_PASSWORD,
          FINAL_PASSWORD,
        ]) {
          expect(row.raw).not.toContain(secret);
        }
        expect(row.raw).not.toContain('scrypt$');
        expect(row.raw).not.toContain(finalLogin.token);
      }
    });

    it('重复用户名/邮箱受控冲突且不新增账号或审计；普通用户不可管理账号与名册', async () => {
      const original = await login(USERNAME, FINAL_PASSWORD);
      const [account] = await sqlClient<{ user_id: string }[]>`
      select user_id from local_account where username = ${USERNAME}
    `;
      const auditCountBefore = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from booking_audit_log
    `;

      for (const body of [
        {
          username: USERNAME,
          email: `different-${randomUUID()}@example.test`,
          displayName: '重复用户名',
          password: INITIAL_PASSWORD,
        },
        {
          username: `it.different.${randomUUID()}`,
          email: EMAIL.toUpperCase(),
          displayName: '重复邮箱',
          password: INITIAL_PASSWORD,
        },
      ]) {
        const response = await request('/api/auth/accounts', {
          token: admin.token,
          body,
        });
        expect(response.status).toBe(409);
        expect(await response.text()).not.toContain(body.password);
      }

      const managementAttempts = await Promise.all([
        request('/api/auth/accounts', { token: original.token }),
        request('/api/auth/accounts', {
          token: original.token,
          body: {
            username: 'it.forbidden.user',
            email: 'it.forbidden@example.test',
            displayName: '越权创建',
            password: INITIAL_PASSWORD,
          },
        }),
        request(`/api/auth/accounts/${account.user_id}/status`, {
          method: 'PATCH',
          token: original.token,
          body: { status: 'disabled' },
        }),
        request(`/api/auth/accounts/${account.user_id}/reset-password`, {
          token: original.token,
          body: { password: RESET_PASSWORD },
        }),
        request('/api/admin/staff', { token: original.token }),
      ]);
      expect(managementAttempts.map((response) => response.status)).toEqual([
        403, 403, 403, 403, 403,
      ]);

      const [accountCount] = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from local_account
    `;
      const [accountVersionCount] = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from local_account where session_version = 5
    `;
      const [auditCountAfter] = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from booking_audit_log
    `;
      expect(accountCount.count).toBe(2); // 仅初始管理员与生命周期账号
      expect(auditCountAfter.count).toBe(auditCountBefore[0].count);
      expect(accountVersionCount.count).toBe(1);
      expect(await accountVersion(account.user_id)).toBe(5);
      await login(USERNAME, FINAL_PASSWORD);
    });

    it('建号带初始角色立即入名册且首登不覆盖；禁止授予 admin；停用可联动名册', async () => {
      const adminAttempt = await request('/api/auth/accounts', {
        token: admin.token,
        body: {
          username: 'it.admin.escalation',
          displayName: '越权管理员',
          password: INITIAL_PASSWORD,
          initialRoles: [{ role: 'admin' }],
        },
      });
      expect(adminAttempt.status).toBe(400);

      const createdRes = await request('/api/auth/accounts', {
        token: admin.token,
        body: {
          username: 'it.debug.tech',
          displayName: '新建调试师',
          password: INITIAL_PASSWORD,
          initialRoles: [{ role: 'debug_technician', domainCode: 'it-debug-tech' }],
        },
      });
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as AccountResponse;

      const rosterBeforeLoginRes = await request('/api/admin/staff', {
        token: admin.token,
      });
      expect(rosterBeforeLoginRes.status).toBe(200);
      const rosterBeforeLogin = (await rosterBeforeLoginRes.json()) as StaffListResponse;
      const memberBeforeLogin = rosterBeforeLogin.items.find(
        (item) => item.userId === created.userId,
      );
      expect(memberBeforeLogin).toBeTruthy();
      expect(memberBeforeLogin?.reviewedAt).not.toBeNull();
      expect(memberBeforeLogin?.roles).toEqual([
        expect.objectContaining({
          role: 'debug_technician',
          active: true,
          domainCode: 'it-debug-tech',
        }),
      ]);

      await login('it.debug.tech', INITIAL_PASSWORD);
      const rosterAfterLoginRes = await request('/api/admin/staff', {
        token: admin.token,
      });
      const rosterAfterLogin = (await rosterAfterLoginRes.json()) as StaffListResponse;
      const memberAfterLogin = rosterAfterLogin.items.find(
        (item) => item.userId === created.userId,
      );
      expect(memberAfterLogin?.roles.map((r) => r.role)).toEqual(['debug_technician']);

      const disableRes = await request(`/api/auth/accounts/${created.userId}/status`, {
        method: 'PATCH',
        token: admin.token,
        body: { status: 'disabled', disableStaff: true },
      });
      expect(disableRes.status).toBe(200);
      expect(await disableRes.json()).toMatchObject({
        userId: created.userId,
        status: 'disabled',
        staffDisabled: true,
      });

      const rosterAfterDisableRes = await request('/api/admin/staff', {
        token: admin.token,
      });
      const rosterAfterDisable = (await rosterAfterDisableRes.json()) as StaffListResponse;
      expect(
        rosterAfterDisable.items.find((item) => item.userId === created.userId)?.status,
      ).toBe('disabled');
    });
  },
);

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { serializePlatformData } from '@server/modules/view/view.controller';
import { streamerMatchCondition } from '@server/common/streamer-match';
import { assertResponsibleOperator } from '@server/common/responsible-operator';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import type { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { fake } from '../helpers/test-doubles';

describe('安全加固回归测试', () => {
  describe('serializePlatformData — 防止 <script> 标签逃逸 XSS', () => {
    it('转义 < > & 和行分隔符，含恶意 csrfToken 时可安全往返 JSON.parse', () => {
      const payload = {
        csrfToken: "abc'</script><script>alert(1)</script>\u2028\u2029&=",
        userId: 'u-1',
      };
      const serialized = serializePlatformData(payload);

      expect(serialized).not.toContain('</script>');
      expect(serialized).not.toContain('<');
      expect(serialized).not.toContain('>');
      expect(serialized).not.toContain('&');
      expect(serialized).not.toContain('\u2028');
      expect(serialized).not.toContain('\u2029');
      expect(JSON.parse(serialized)).toEqual(payload);
    });
  });

  describe('streamerMatchCondition 与 assertResponsibleOperator', () => {
    it('streamerMatchCondition 同时兼容 NULL 与空串 sph_id 兜底昵称匹配', () => {
      const cond = streamerMatchCondition('sph_id', 'nickname', 'SPH_NEW', '测试主播');
      const chunks = JSON.stringify(cond);
      expect(chunks).toContain('IS NULL OR');
      expect(chunks).toContain("= ''");
    });

    it('assertResponsibleOperator 在当前用户名为空时 fail-closed 拦截', async () => {
      const mockDb = fake<PostgresJsDatabase>({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ operator: '管理员甲' }],
            }),
          }),
        }),
      });

      await expect(
        assertResponsibleOperator(mockDb, 'SPH_123', '某主播', {
          skip: false,
          userId: 'u-non-admin',
          userName: '',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('并发乐观锁防线（DebugBooking / DebugBan）', () => {
    it('DebugBookingService.cancelBooking 在 UPDATE 条件中带 verdict IS NULL', async () => {
      const capturedWhere: Array<SQL | undefined> = [];
      const whereSpy = jest.fn((cond?: SQL) => {
        capturedWhere.push(cond);
        return {
          returning: async () => [{ id: 'db-1' }],
        };
      });
      const mockDb = fake<PostgresJsDatabase>({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: 'db-1',
                  bookingDate: '2030-01-01',
                  slotIndex: 1,
                  technicianId: 'debug_a',
                  status: 'confirmed',
                  verdict: null,
                  bookedBy: 'u-op',
                  operatorName: '运营甲',
                  streamerNickname: '主播甲',
                  streamerSphId: null,
                },
              ],
            }),
          }),
        }),
        update: () => ({
          set: () => ({
            where: whereSpy,
          }),
        }),
      });
      const service = new DebugBookingService(
        mockDb,
        fake<RoomMaintenanceService>({}),
        fake<AuditService>({ record: async () => ({}) }),
        fake<OutboxService>({
          enqueueText: async () => ({ inserted: true }),
        }),
        fake<FeishuOpenIdResolver>({
          resolveStaffOpenId: async () => ({ openId: null, source: 'fallback' }),
        }),
        fake<DebugBanService>({}),
      );

      await service.cancelBooking(
        'db-1',
        { reason: '临时取消' },
        { userId: 'u-op', userName: '运营甲' },
      );

      expect(whereSpy).toHaveBeenCalledTimes(1);
      const renderedWhere = new PgDialect().sqlToQuery(capturedWhere[0]!).sql;
      expect(renderedWhere).toContain('"verdict" is null');
    });

    it('DebugBanService.resolveAppeal / liftBan 在乐观更新 0 行时抛 409 且不写审计', async () => {
      const auditRecord = jest.fn();
      const mockDb = fake<PostgresJsDatabase>({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: 'ban-1',
                  operatorName: '运营甲',
                  tier: 'permanent',
                  status: 'active',
                  appealStatus: 'pending',
                  triggerBookingId: 'db-1',
                  bannedAt: new Date(),
                },
              ],
            }),
          }),
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [],
            }),
          }),
        }),
      });
      const banService = new DebugBanService(
        mockDb,
        fake<AuditService>({ record: auditRecord }),
      );

      await expect(
        banService.resolveAppeal(
          'ban-1',
          { approved: true, reason: '通过' },
          { userId: 'admin-1', userName: '管理员' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        banService.liftBan(
          'ban-1',
          { reason: '手动解除' },
          { userId: 'admin-1', userName: '管理员' },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(auditRecord).not.toHaveBeenCalled();
    });
  });

  describe('DebugBookingService 日期入参守卫', () => {
    it('非法日期字符串在进入 isDateBookable 前被 400 拦截而非 500', async () => {
      const mockDb = fake<PostgresJsDatabase>({});
      const service = new DebugBookingService(
        mockDb,
        fake<RoomMaintenanceService>({}),
        fake<AuditService>({}),
        fake<OutboxService>({}),
        fake<FeishuOpenIdResolver>({}),
        fake<DebugBanService>({}),
      );

      await expect(
        service.createBooking(
          {
            bookingDate: '2026-12-01T00:00:00Z',
            technicianId: 'debug_a',
            slotIndex: 1,
            streamerNickname: '主播甲',
            streamerCategory: 'beauty',
            debugTypes: ['beauty'],
            beforeImage: 'https://example.com/a.png',
          },
          { userId: 'u-op', userName: '运营甲' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

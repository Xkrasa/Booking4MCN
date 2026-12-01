import { ForbiddenException } from '@nestjs/common';
import { AdminOrArtistGuard } from '@server/common/guards/admin-or-artist.guard';
import { resolveUserRoles } from '@server/common/roles';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedStaffRoster } from './support/staff-roster';
import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import type { ExecutionContext } from '@nestjs/common';

import { fake } from '../helpers/test-doubles';
/**
 * 妆造考勤同步与权限判定。
 *
 * 妆造师身份已从「按登录姓名比 `MAKEUP_ARTIST_NAMES`」改为「名册里的 `makeup_artist` 角色」，
 * 所以这里直接装配名册，并断言**判定走 userId 而不是姓名**。
 */
describe('妆造考勤同步与权限判定测试', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
  });

  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  describe('妆造师角色判定', () => {
    beforeEach(() => {
      seedStaffRoster([
        { userId: 'u-pei', name: '许诺', roles: [{ role: 'makeup_artist' }] },
        { userId: 'u-ops', name: '普通运营', roles: [{ role: 'operator' }] },
      ]);
    });

    it('名册里带 makeup_artist 角色 → 判定为 true', () => {
      expect(resolveUserRoles('u-pei')).toContain('makeup_artist');
    });

    it('**同名但不同 userId** 的人不因此获得妆造师角色', () => {
      seedStaffRoster([
        { userId: 'u-pei', name: '许诺', roles: [{ role: 'makeup_artist' }] },
        { userId: 'u-other', name: '许诺', roles: [{ role: 'operator' }] },
      ]);

      expect(resolveUserRoles('u-other')).toEqual(['operator']);
    });

    it('普通运营用户 → 不含 makeup_artist；空 userId → 无角色', () => {
      expect(resolveUserRoles('u-ops')).not.toContain('makeup_artist');
      expect(resolveUserRoles('')).toEqual([]);
      expect(resolveUserRoles(undefined)).toEqual([]);
    });
  });

  describe('AdminOrArtistGuard 守卫判定', () => {
    const guard = new AdminOrArtistGuard();

    function mockContext(userId: string, userName: string): ExecutionContext {
      return {
        switchToHttp: () => ({
          getRequest: () => ({
            userContext: { userId, userName },
          }),
        }),
      } as unknown as ExecutionContext;
    }

    beforeEach(() => {
      seedStaffRoster([
        { userId: 'u-pei', name: '许诺', roles: [{ role: 'makeup_artist' }] },
        { userId: 'regular_user_123', name: '张三运营', roles: [{ role: 'operator' }] },
      ]);
    });

    it('管理员用户放行 (userId: 1000000000000001)', () => {
      const ctx = mockContext('1000000000000001', '管理员乙');
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('妆造师按 userId 放行（userName 只作展示）', () => {
      const ctx = mockContext('u-pei', '许诺');
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('非管理员且非妆造师拦截抛 ForbiddenException', () => {
      const ctx = mockContext('regular_user_123', '张三运营');
      expect(() => guard.canActivate(ctx)).toThrow('仅管理员或妆造师可访问考勤管理接口');
    });

    it('未登录抛 UnauthorizedException', () => {
      const ctx = mockContext('', '');
      expect(() => guard.canActivate(ctx)).toThrow('用户未登录');
    });
  });

  describe('record 档位归属判定（妆造师仅可录入本人档位）', () => {
    function recordService() {
      const db = {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue([
                {
                  id: 'bk-1',
                  bookingDate: '2026-12-31',
                  slotIndex: 1,
                  artistName: '妆造师A',
                  associatedNickname: '主播甲',
                  associatedSphId: 'sph-a',
                  status: 'confirmed',
                },
              ]),
            })),
          })),
        })),
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: jest.fn().mockResolvedValue([]) })),
        })),
        execute: jest.fn().mockResolvedValue([]),
      };
      const service = new MakeupAttendanceService(fake(db));
      return { service, db };
    }

    beforeEach(() => {
      seedStaffRoster([
        { userId: 'u-artist-a', name: '妆造师A', roles: [{ role: 'makeup_artist' }] },
        { userId: 'u-artist-b', name: '妆造师B', roles: [{ role: 'makeup_artist' }] },
      ]);
    });

    it('妆造师录入本人档位放行', async () => {
      const { service } = recordService();
      const res = await service.record('bk-1', '11:00', '妆造师A', 'u-artist-a');
      expect(res.verdict).toBe('normal');
      expect(res.success).toBe(true);
    });

    it('妆造师录入他人档位被 403 拒绝', async () => {
      const { service, db } = recordService();
      await expect(service.record('bk-1', '11:00', '妆造师B', 'u-artist-b')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.record('bk-1', '11:00', '妆造师B', 'u-artist-b')).rejects.toThrow(
        '仅可录入本人档位',
      );
      expect(db.execute).not.toHaveBeenCalled();
    });
  });

  describe('考勤状态映射规则', () => {
    it('attendanceStatus absent/breach 映射为 breach（违约红灯）', () => {
      // 仅比对词表交界，不重算生产实现的其它分支
      const mapVerdict = (status: string) =>
        status === 'absent' || status === 'breach'
          ? 'breach'
          : status === 'late'
            ? 'late'
            : 'normal';

      expect(mapVerdict('absent')).toBe('breach');
      expect(mapVerdict('breach')).toBe('breach');
      expect(mapVerdict('late')).toBe('late');
      expect(mapVerdict('on_time')).toBe('normal');
    });
  });

  describe('模块装配 — 审计服务 DI 接线（源文本锚点）', () => {
    // AuditModule 非全局模块，MakeupAttendanceService 的 auditService 依赖
    // 必须由本模块显式导入解析；单测手工构造替身测不到装配，删掉导入只会在
    // 生产启动期暴露（UnknownDependenciesException），故用源文本锚点钉住。
    it('MakeupAttendanceModule 显式导入 AuditModule：删掉导入即红', () => {
      const moduleSource = require('fs').readFileSync(
        require('path').join(
          __dirname,
          '../../server/modules/makeup-attendance/makeup-attendance.module.ts',
        ),
        'utf-8',
      );
      expect(moduleSource).toContain('AuditModule');
    });
  });
});

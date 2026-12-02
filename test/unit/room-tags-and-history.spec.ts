import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { ResourceAdminService } from '@server/modules/staff/resource-admin.service';
import { listScheduleRoomsQuery } from '@server/modules/admin-schedule/schedule-grid-query';
import {
  collectMissingHistoricalRoomIds,
  normalizeRoomTags,
  parseRoomTagsInput,
} from '@shared/resource';
import { fake } from '../helpers/test-doubles';

function makeChain(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  const pass = () => chain;
  Object.assign(chain, {
    from: pass,
    where: pass,
    orderBy: () => Promise.resolve(rows),
    then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
  });
  return chain;
}

describe('房间设备标签与停用房历史可见（OPT-09 / ADR-0011）', () => {
  describe('normalizeRoomTags & parseRoomTagsInput', () => {
    it('支持去空白、去重、中英文逗号及顿号分隔', () => {
      expect(normalizeRoomTags([' 绿幕 ', '', '4K相机', '绿幕', '立体声 '])).toEqual([
        '绿幕',
        '4K相机',
        '立体声',
      ]);
      expect(parseRoomTagsInput('绿幕, 4K相机、提词器，绿幕\n补光灯')).toEqual([
        '绿幕',
        '4K相机',
        '提词器',
        '补光灯',
      ]);
    });
  });

  describe('collectMissingHistoricalRoomIds', () => {
    it('并集纳入有预约或有对应域维保块的停用房间，忽略活跃房与异域维保', () => {
      const active = new Set(['room-active']);
      const missing = collectMissingHistoricalRoomIds(
        active,
        ['room-active', 'room-hist-book', null, 'room-hist-book'],
        [
          { roomType: 'live', roomId: 'room-hist-maint' },
          { roomType: 'live', roomId: 'room-active' },
          { roomType: 'makeup', roomId: 'mk-only' },
          { roomType: 'debug', roomId: 'dbg-only' },
        ],
        'live',
      );
      expect(missing).toEqual(['room-hist-book', 'room-hist-maint']);
    });
  });

  describe('ResourceAdminService.upsert 标签校验与透传', () => {
    function makeResourceService() {
      const updateSet = jest.fn((_values?: Record<string, unknown>) => ({
        where: jest.fn(() => ({
          returning: jest.fn().mockResolvedValue([{ id: 'room-1' }]),
        })),
      }));
      const insertValues = jest.fn((_values?: Record<string, unknown>) => ({
        returning: jest.fn().mockResolvedValue([{ id: 'room-new' }]),
      }));
      const db = {
        select: jest.fn(() => makeChain([{ sortOrder: 0 }])),
        update: jest.fn(() => ({ set: updateSet })),
        insert: jest.fn(() => ({ values: insertValues })),
      };
      const audit = { record: jest.fn().mockResolvedValue({}) };
      const service = new ResourceAdminService(
        fake(db),
        audit as unknown as AuditService,
        {} as unknown as ExternalStreamerService,
      );
      return { service, updateSet, insertValues };
    }

    it('超过 10 个标签或单标签超 20 字时拒绝写入', async () => {
      const { service, insertValues } = makeResourceService();
      const tooMany = Array.from({ length: 11 }, (_, i) => `标签${i}`);

      await expect(
        service.upsert({ kind: 'live', name: '直播间1', tags: tooMany }, { userId: 'u-1' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.upsert(
          { kind: 'live', name: '直播间1', tags: ['超'.repeat(21)] },
          { userId: 'u-1' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(insertValues).not.toHaveBeenCalled();
    });

    it('更新未传 tags 时不覆盖原有 tags；传入时归一化落库', async () => {
      const { service, updateSet } = makeResourceService();

      await service.upsert({ kind: 'live', id: 'room-1', name: 'A1' }, { userId: 'u-1' });
      expect(updateSet.mock.calls[0][0]).not.toHaveProperty('tags');

      await service.upsert(
        { kind: 'live', id: 'room-1', name: 'A1', tags: [' 绿幕 ', '绿幕', '4K相机'] },
        { userId: 'u-1' },
      );
      expect(updateSet.mock.calls[1][0]).toEqual(
        expect.objectContaining({ tags: ['绿幕', '4K相机'] }),
      );
    });
  });

  describe('listScheduleRoomsQuery 历史周停用房回补', () => {
    it('传入 weekStart 时并入该周有预约或维保的停用房并标记 active=false', async () => {
      const selects = [
        [{ id: 'room-live', name: '1号直播间', tags: ['绿幕'] }],
        [{ roomId: 'room-disabled-book' }],
        [{ id: 'room-disabled-book', name: '旧2号房', tags: ['立式双机位'] }],
      ];
      const db = {
        select: jest.fn(() => makeChain(selects.shift() ?? [])),
      } as unknown as PostgresJsDatabase;

      const maintenance = {
        getBlocksForDates: jest.fn().mockResolvedValue({}),
      };

      const res = await listScheduleRoomsQuery(db, 'streamer', {
        weekStart: '2026-11-02',
        maintenance: maintenance as never,
      });

      expect(res.rooms).toEqual([
        { id: 'room-live', name: '1号直播间', tags: ['绿幕'] },
        {
          id: 'room-disabled-book',
          name: '旧2号房',
          active: false,
          tags: ['立式双机位'],
        },
      ]);
    });
  });
});

import type { PostgresJsDatabase } from '@server/platform';
import { InAppNotificationService } from '@server/modules/notification/in-app-notification.service';
import { normalizeInAppNotificationResponse } from '@shared/in-app-notification';

describe('站内通知中心（OPT-10）', () => {
  describe('normalizeInAppNotificationResponse', () => {
    it('兼容兜底 { items: [] } 与非标准对象，并从未读行推导 unreadCount', () => {
      expect(normalizeInAppNotificationResponse(null)).toEqual({
        items: [],
        unreadCount: 0,
      });
      expect(normalizeInAppNotificationResponse({ items: [] })).toEqual({
        items: [],
        unreadCount: 0,
      });

      const res = normalizeInAppNotificationResponse({
        items: [
          { id: 'n-1', title: '预约已批准', body: '详情', readAt: null },
          {
            id: 'n-2',
            title: '历史已读',
            body: '',
            readAt: '2026-11-30T10:00:00.000Z',
          },
        ],
      });
      expect(res.items).toHaveLength(2);
      expect(res.unreadCount).toBe(1);
    });
  });

  describe('InAppNotificationService', () => {
    it('createSafe 在空 userId/title 时跳过；写库报错时不向外抛错', async () => {
      const insertValues = jest.fn().mockRejectedValue(new Error('DB down'));
      const db = {
        insert: jest.fn(() => ({ values: insertValues })),
      } as unknown as PostgresJsDatabase;
      const service = new InAppNotificationService(db);

      await service.createSafe({
        userId: '  ',
        kind: 'booking_approved',
        title: '预约已批准',
      });
      expect(insertValues).not.toHaveBeenCalled();

      await expect(
        service.createSafe({
          userId: 'u-1',
          kind: 'booking_approved',
          title: '预约已批准',
          body: '内容',
        }),
      ).resolves.toBeUndefined();
      expect(insertValues).toHaveBeenCalledTimes(1);
    });

    it('listForUser 返回最新列表与未读计数', async () => {
      const createdAt = new Date('2026-12-01T08:00:00.000Z');
      const limitMock = jest.fn().mockResolvedValue([
        {
          id: 'n-1',
          userId: 'u-1',
          kind: 'booking_approved',
          title: '预约已批准',
          body: '早班已批准',
          link: '/streamer-booking',
          relatedBookingId: 'bk-1',
          readAt: null,
          createdAt,
        },
      ]);
      const db = {
        select: jest
          .fn()
          .mockReturnValueOnce({
            from: jest.fn(() => ({
              where: jest.fn(() => ({
                orderBy: jest.fn(() => ({ limit: limitMock })),
              })),
            })),
          })
          .mockReturnValueOnce({
            from: jest.fn(() => ({
              where: jest.fn().mockResolvedValue([{ total: 3 }]),
            })),
          }),
      } as unknown as PostgresJsDatabase;

      const service = new InAppNotificationService(db);
      const res = await service.listForUser('u-1', 20);

      expect(res.unreadCount).toBe(3);
      expect(res.items).toEqual([
        {
          id: 'n-1',
          userId: 'u-1',
          kind: 'booking_approved',
          title: '预约已批准',
          body: '早班已批准',
          link: '/streamer-booking',
          relatedBookingId: 'bk-1',
          readAt: null,
          createdAt: createdAt.toISOString(),
        },
      ]);
    });

    it('markRead、markAllRead 与 pruneOldReadNotifications 返回预期计数', async () => {
      const updateReturning = jest.fn().mockResolvedValue([{ id: 'n-1' }, { id: 'n-2' }]);
      const updateWhere = jest
        .fn()
        .mockReturnValueOnce(Promise.resolve([]))
        .mockReturnValueOnce({ returning: updateReturning });
      const deleteReturning = jest.fn().mockResolvedValue([{ id: 'old-1' }]);

      const db = {
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: updateWhere })),
        })),
        delete: jest.fn(() => ({
          where: jest.fn(() => ({ returning: deleteReturning })),
        })),
      } as unknown as PostgresJsDatabase;

      const service = new InAppNotificationService(db);
      await expect(service.markRead('u-1', 'n-1')).resolves.toEqual({ success: true });
      await expect(service.markAllRead('u-1')).resolves.toEqual({ updatedCount: 2 });
      await expect(service.pruneOldReadNotifications()).resolves.toBe(1);
    });
  });
});

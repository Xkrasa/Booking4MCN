import type { PostgresJsDatabase } from '@server/platform';
import { BadRequestException } from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE } from '@shared/debug-booking';

/**
 * 新人判定预检（供前端决定「新人主播」人群是否可选）。
 *
 * 口径与创建校验完全一致：**当日存在非终态试播（trial）直播预约**即新人。
 * 该接口与档位无关，因此前端在选定主播后就能给出即时反馈。
 */

function makeService(rows: unknown[]) {
  const node: Record<string, unknown> = {};
  const passthrough = () => node;
  Object.assign(node, {
    from: passthrough,
    where: passthrough,
    limit: passthrough,
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  });

  let selectCount = 0;
  const db = fake<PostgresJsDatabase>({
    select: () => {
      selectCount += 1;
      return node;
    },
  });

  return {
    service: new DebugBookingService(
      db,
      fake<RoomMaintenanceService>({
        assertDebugSlotOpen: async () => undefined,
        listPausedDebugSlots: async () => [],
      }),
      fake<AuditService>({ record: async () => ({}) }),
      fake<OutboxService>({
        enqueue: async () => ({ inserted: true }),
        enqueueText: OutboxService.prototype.enqueueText,
      }),
      fake<FeishuOpenIdResolver>({
        resolveStaffOpenId: async (staff) => ({
          openId: staff.openId?.trim() || null,
          source: 'fallback',
        }),
      }),
      new DebugBanService(db, fake<AuditService>({ record: async () => ({}) })),
    ),
    selectCount: () => selectCount,
  };
}

describe('新人判定预检', () => {
  it('当日存在试播排班 → 判定为新人', async () => {
    const { service } = makeService([{ id: 'trial-1' }]);
    const res = await service.checkNewbie('2026-09-26', '小鱼');

    expect(res.isNewbie).toBe(true);
    expect(res.message).toContain('新人主播');
  });

  it('当日无试播排班 → 非新人，提示与创建时的拒绝文案一致', async () => {
    const { service } = makeService([]);
    const res = await service.checkNewbie('2026-09-26', '小鱼');

    expect(res.isNewbie).toBe(false);
    expect(res.message).toBe(DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE);
  });

  it('昵称为空 → 直接判非新人，且不查库', async () => {
    const { service, selectCount } = makeService([{ id: 'trial-1' }]);
    const res = await service.checkNewbie('2026-09-26', '   ');

    expect(res.isNewbie).toBe(false);
    expect(selectCount()).toBe(0);
  });

  it('日期格式无效 → 拒绝', async () => {
    const { service } = makeService([]);
    await expect(service.checkNewbie('2026/09/26', '小鱼')).rejects.toThrow(
      BadRequestException,
    );
  });
});

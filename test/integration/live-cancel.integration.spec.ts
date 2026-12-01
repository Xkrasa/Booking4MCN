import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { AuditService } from '@server/modules/audit/audit.service';
import {
  createDb,
  createSql,
  describeIntegration,
  requireIntegrationUrl,
  setupTestDatabase,
  truncateTables,
  type IntegrationSql,
} from './support/test-db';

/**
 * 直播取消的事务边界——**真实数据库**（票 05 的验收，票 13 的接缝）。
 *
 * 替身能证明"都拿同一个 tx 句柄"，证明不了"失败后真的回滚"。这里用一条
 * BEFORE INSERT 触发器让强制审计必然失败，然后检查三张表：预约仍 confirmed、
 * 妆造仍 confirmed、outbox 零行。真实回滚只有真库能给。
 */

const TABLES = [
  'live_booking',
  'makeup_booking',
  'attendance_log',
  'notification_outbox',
  'booking_audit_log',
  'live_room',
  'makeup_room',
] as const;

const USER_ID = 'u-it-owner';

function beijingNowParts(): { date: string; hour: number } {
  const now = new Date(Date.now() + 8 * 3600_000);
  return {
    date: now.toISOString().slice(0, 10),
    hour: now.getUTCHours(),
  };
}

describeIntegration('直播取消：事务与级联（真实库）', () => {
  let sqlClient: IntegrationSql;
  let service: LiveBookingService;

  beforeAll(async () => {
    sqlClient = createSql(requireIntegrationUrl());
    await setupTestDatabase(sqlClient);
    const db = createDb(sqlClient);
    const outbox = new OutboxService(db as never);
    const audit = new AuditService(db as never);
    service = new LiveBookingService(
      db as never,
      outbox as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      audit as never,
    );
  });

  afterAll(async () => {
    if (sqlClient) await sqlClient.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await truncateTables(sqlClient, TABLES);
    await sqlClient.unsafe(
      'DROP TRIGGER IF EXISTS it_deny_audit_trg ON booking_audit_log',
    );
  });

  async function seedBooking(options: { date: string; startHour: number }) {
    const [room] = await sqlClient<{ id: string }[]>`
      insert into live_room (name) values ('集成测试直播间') returning id
    `;
    const [makeupRoom] = await sqlClient<{ id: string }[]>`
      insert into makeup_room (name) values ('集成测试化妆间') returning id
    `;
    const [booking] = await sqlClient<{ id: string }[]>`
      insert into live_booking
        (room_id, booking_date, start_hour, end_hour, streamer_nickname,
         streamer_sph_id, operator_name, status, booking_type, booked_by)
      values
        (${room.id}, ${options.date}, ${options.startHour}, ${options.startHour + 1},
         '集成主播', 'sph-it', '运营甲', 'confirmed', 'streamer', ${USER_ID})
      returning id
    `;
    const [makeup] = await sqlClient<{ id: string }[]>`
      insert into makeup_booking
        (room_id, booking_date, slot_index, slot_name, artist_name,
         associated_sph_id, operator_name, status, booked_by, linked_live_booking_id)
      values
        (${makeupRoom.id}, ${options.date}, 1, '第1档 13:00-14:30', '妆造师乙',
         'sph-it', '运营甲', 'confirmed', ${USER_ID}, ${booking.id})
      returning id
    `;
    return { roomId: room.id, bookingId: booking.id, makeupId: makeup.id };
  }

  it('强制审计失败 → 整体回滚：预约/妆造仍 confirmed、outbox 零行', async () => {
    const { bookingId, makeupId } = await seedBooking({
      date: '2099-01-05',
      startHour: 10,
    });

    await sqlClient.unsafe(`
      CREATE OR REPLACE FUNCTION it_deny_audit() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'audit denied by integration test'; END;
      $$ LANGUAGE plpgsql
    `);
    await sqlClient.unsafe(`
      CREATE TRIGGER it_deny_audit_trg BEFORE INSERT ON booking_audit_log
      FOR EACH ROW EXECUTE FUNCTION it_deny_audit()
    `);

    await expect(
      service.cancelBooking(bookingId, USER_ID, '临时有事', '管理员乙'),
    ).rejects.toThrow();

    const [booking] = await sqlClient<{ status: string }[]>`
      select status from live_booking where id = ${bookingId}
    `;
    const [makeup] = await sqlClient<{ status: string }[]>`
      select status from makeup_booking where id = ${makeupId}
    `;
    const [{ count }] = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from notification_outbox
    `;

    expect(booking.status).toBe('confirmed');
    expect(makeup.status).toBe('confirmed');
    expect(count).toBe(0);
  });

  it('成功路径：预约与联动妆造同时取消，两条通知入队，一条审计落库', async () => {
    const { bookingId, makeupId } = await seedBooking({
      date: '2099-01-05',
      startHour: 10,
    });

    const res = await service.cancelBooking(
      bookingId,
      USER_ID,
      '临时有事',
      '管理员乙',
    );

    expect(res.success).toBe(true);
    expect(res.cascadeMakeupCancelled).toBe(true);
    expect(res.isNoShow).toBe(false);

    const [booking] = await sqlClient<{ status: string }[]>`
      select status from live_booking where id = ${bookingId}
    `;
    const [makeup] = await sqlClient<{ status: string }[]>`
      select status from makeup_booking where id = ${makeupId}
    `;
    const [{ count: outboxCount }] = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from notification_outbox
    `;
    const [{ count: auditCount }] = await sqlClient<{ count: number }[]>`
      select count(*)::int as count from booking_audit_log
        where booking_id = ${bookingId} and action = 'booking.cancel'
    `;

    expect(booking.status).toBe('cancelled');
    expect(makeup.status).toBe('cancelled');
    expect(outboxCount).toBe(2); // 直播状态 + 联动妆造取消
    expect(auditCount).toBe(1);
  });

  it('临期取消：违约考勤与取消在同一事务内提交', async () => {
    const { date, hour } = beijingNowParts();
    const { bookingId } = await seedBooking({ date, startHour: hour });

    const res = await service.cancelBooking(
      bookingId,
      USER_ID,
      '临时有事',
      '管理员乙',
    );

    expect(res.isNoShow).toBe(true);
    const rows = await sqlClient<{ verdict: string }[]>`
      select verdict from attendance_log where booking_id = ${bookingId}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0].verdict).toBe('breach');
  });
});

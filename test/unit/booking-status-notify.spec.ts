import { enqueueAppointmentStatusNotification } from '@server/common/booking-status-notify';

describe('enqueueAppointmentStatusNotification', () => {
  function createOutboxStub() {
    const enqueue = jest.fn().mockResolvedValue({ inserted: true });
    return { enqueue };
  }

  it('skips enqueue when receivers is empty', async () => {
    const outbox = createOutboxStub();
    await enqueueAppointmentStatusNotification(outbox, {
      appointmentId: 'bk-1',
      oldStatus: 'confirmed',
      newStatus: 'cancelled',
      receivers: [],
    });
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('normalizes status labels, omits empty streamer fields, and derives deterministic idempotencyKey', async () => {
    const outbox = createOutboxStub();
    const fakeExecutor = { execute: jest.fn() };
    await enqueueAppointmentStatusNotification(
      outbox,
      {
        appointmentId: 'bk-2',
        oldStatus: 'pending_approval',
        newStatus: 'confirmed',
        receivers: ['u1', 'u2'],
        streamer: { nickname: '小美', sphId: '' },
      },
      fakeExecutor,
    );

    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    const [topic, payload, opts, executor] = outbox.enqueue.mock.calls[0];
    expect(topic).toBe('feishu.appointment_status');
    expect(payload).toEqual({
      appointment_id: 'bk-2',
      old_status: '待审批',
      new_status: '已确认',
      receiver_users: ['u1', 'u2'],
      streamer_nickname: '小美',
    });
    expect(opts).toEqual({
      relatedBookingId: 'bk-2',
      idempotencyKey: 'appointment_status:bk-2:confirmed:u1,u2',
    });
    expect(executor).toBe(fakeExecutor);
  });

  it('generates distinct deterministic keys across different newStatus or receivers', async () => {
    const outbox = createOutboxStub();
    await enqueueAppointmentStatusNotification(outbox, {
      appointmentId: 'bk-3',
      oldStatus: '已确认',
      newStatus: '被替换',
      receivers: ['owner-1'],
    });
    await enqueueAppointmentStatusNotification(outbox, {
      appointmentId: 'bk-3',
      oldStatus: '已确认',
      newStatus: '已被高分替换(高分主播胜出)',
      receivers: ['admin-1', 'admin-2'],
    });

    const key1 = outbox.enqueue.mock.calls[0][2].idempotencyKey;
    const key2 = outbox.enqueue.mock.calls[1][2].idempotencyKey;
    expect(key1).toBe('appointment_status:bk-3:被替换:owner-1');
    expect(key2).toBe('appointment_status:bk-3:已被高分替换(高分主播胜出):admin-1,admin-2');
    expect(key1).not.toBe(key2);
  });
});

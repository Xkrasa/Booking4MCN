import { MakeupFeedbackRemindAutomationService } from '@server/modules/makeup-feedback-remind/makeup-feedback-remind.automation';
import { fake } from '../helpers/test-doubles';

/**
 * 妆造反馈提醒的收件人映射与失败文案。
 *
 * 背景（2026-11-09 三档 400）：`makeup_booking.artist_name` 存的是工位名
 * 「妆造师A / 妆造师B」，提醒只能靠姓名映射；旧别名指向已停用账号的 open_id，
 * 每档都报 230013 `Bot has NO availability to this user`。现在两个工位都归妆造负责人。
 */

const ARTIST_LEAD_OPEN_ID = 'ou_00000000000000000000000000000020';
const RETIRED_OPEN_ID = 'ou_00000000000000000000000000000021';
const OPERATOR_OPEN_ID = 'ou_00000000000000000000000000000011';

type RemindFn = (slotIndex: number, slotName: string) => Promise<void>;

function makeService(options: {
  bookings: Array<{ id: string; operatorName: string; artistName: string }>;
  failures?: Array<{ openId: string; error: string }>;
}) {
  const db = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockResolvedValue(options.bookings),
    execute: jest.fn().mockResolvedValue([]),
  };
  const sendTextMessagesToUsers = jest
    .fn()
    .mockResolvedValue(options.failures ?? []);
  const svc = new MakeupFeedbackRemindAutomationService(
    fake(db),
    fake({ sendTextMessagesToUsers }),
  );
  const remind = (svc as unknown as { remindForSlot: RemindFn }).remindForSlot;
  return {
    db,
    sendTextMessagesToUsers,
    remind: (slotIndex: number, slotName: string) =>
      remind.call(svc, slotIndex, slotName),
  };
}

describe('makeup-feedback-remind 收件人映射', () => {
  it('妆造师A → 妆造负责人当前 open_id，且不再使用停用账号', async () => {
    const { remind, sendTextMessagesToUsers } = makeService({
      bookings: [{ id: 'b1', operatorName: '褚明', artistName: '妆造师A' }],
    });

    await remind(3, '第3档 16:20-17:50');

    const [openIds] = sendTextMessagesToUsers.mock.calls[0];
    expect(openIds).toContain(ARTIST_LEAD_OPEN_ID);
    expect(openIds).toContain(OPERATOR_OPEN_ID);
    expect(openIds).not.toContain(RETIRED_OPEN_ID);
  });

  it('妆造师B 同样映射到妆造负责人', async () => {
    const { remind, sendTextMessagesToUsers } = makeService({
      bookings: [{ id: 'b2', operatorName: '沈杰', artistName: '妆造师B' }],
    });

    await remind(4, '第4档 18:30-20:00');

    const [openIds] = sendTextMessagesToUsers.mock.calls[0];
    expect(openIds).toContain(ARTIST_LEAD_OPEN_ID);
  });

  it('运营名单走 operator-notify 唯一来源：此前缺失的韩雪可解析', async () => {
    const { remind, sendTextMessagesToUsers } = makeService({
      bookings: [{ id: 'b4', operatorName: '韩雪', artistName: '妆造师A' }],
    });

    await remind(2, '第2档 14:40-16:10');

    const [openIds] = sendTextMessagesToUsers.mock.calls[0];
    expect(openIds).toContain('ou_00000000000000000000000000000015');
    expect(openIds).toContain(ARTIST_LEAD_OPEN_ID);
  });

  it('230013 失败写入受控摘要，不泄露姓名、open_id 或原始报文', async () => {
    const { remind, db } = makeService({
      bookings: [{ id: 'b3', operatorName: '韩雪', artistName: '妆造师A' }],
      failures: [
        {
          openId: ARTIST_LEAD_OPEN_ID,
          error:
            'Request failed with status code 400 [400] {"code":230013,"msg":"Bot has NO availability to this user."}',
        },
      ],
    });

    await remind(5, '第5档 20:10-21:40');

    expect(db.execute).toHaveBeenCalledTimes(1);
    const sqlText = JSON.stringify(db.execute.mock.calls[0][0]);
    expect(sqlText).toContain('code=230013');
    expect(sqlText).not.toContain('Bot has NO availability');
    expect(sqlText).not.toContain('韩雪');
    expect(sqlText).not.toContain('妆造师A');
    expect(sqlText).not.toContain(ARTIST_LEAD_OPEN_ID);
  });
});

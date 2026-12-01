import {
  liveBookingInsertValues,
  normalizeLiveBookingCommand,
  type NormalizeLiveBookingInput,
} from '@server/modules/live-booking/live-booking-command';

/**
 * 直播预约的落库构造接缝。
 *
 * 要防的回归是**归属被请求体改写**：置换分支曾经直接写 `dto.operatorName`，
 * 普通运营只要走那条分支就能把预约挂到别人名下（并让别人获得该预约的归属权限）。
 * 因此这里钉住「运营名只有一条规则」，以及占位 SphID 的三种来源互不串味。
 */

const base = (overrides: Partial<NormalizeLiveBookingInput> = {}): NormalizeLiveBookingInput => ({
  roomId: 'room-1',
  bookingDate: '2026-11-02',
  startHour: 10,
  endHour: 12,
  streamerNickname: '  小鱼  ',
  streamerSphId: 'sph-1',
  operatorName: '别人',
  bookingType: 'streamer',
  ...overrides,
});

describe('normalizeLiveBookingCommand — 运营归属', () => {
  it('普通运营：忽略请求体里的运营名，取登录身份', () => {
    const command = normalizeLiveBookingCommand(base(), {
      canSpecifyOperator: false,
      actorName: '张三',
      operatorFallback: '运营',
    });
    expect(command.operatorName).toBe('张三');
  });

  it('管理员补录：保留指定值', () => {
    const command = normalizeLiveBookingCommand(base({ operatorName: '当时的运营' }), {
      canSpecifyOperator: true,
      actorName: '管理员甲',
      operatorFallback: '运营',
    });
    expect(command.operatorName).toBe('当时的运营');
  });

  it('登录名为空时依次回退：请求体（仅管理员）→ 登录名 → 兜底', () => {
    expect(
      normalizeLiveBookingCommand(base({ operatorName: '' }), {
        canSpecifyOperator: true,
        actorName: '',
        operatorFallback: '管理员',
      }).operatorName,
    ).toBe('管理员');

    expect(
      normalizeLiveBookingCommand(base(), {
        canSpecifyOperator: false,
        actorName: '',
        operatorFallback: '运营',
      }).operatorName,
    ).toBe('运营');
  });
});

describe('normalizeLiveBookingCommand — 主播标识', () => {
  it('昵称去空白；落库 SphID 保留原值', () => {
    const command = normalizeLiveBookingCommand(base(), {
      canSpecifyOperator: false,
      actorName: '张三',
      operatorFallback: '运营',
    });
    expect(command.streamerNickname).toBe('小鱼');
    expect(command.streamerSphId).toBe('sph-1');
    expect(command.warehouseSphId).toBe('sph-1');
  });

  it('缺 SphID：试播落 TRIAL，普通创建落 NEW_STREAMER', () => {
    const common = { canSpecifyOperator: false, actorName: '张三', operatorFallback: '运营' };
    expect(
      normalizeLiveBookingCommand(base({ streamerSphId: '', bookingType: 'trial' }), common)
        .streamerSphId,
    ).toBe('TRIAL');
    expect(
      normalizeLiveBookingCommand(base({ streamerSphId: '', bookingType: 'streamer' }), common)
        .streamerSphId,
    ).toBe('NEW_STREAMER');
  });

  it('管理员强制创建：缺 SphID 落 SPH_ADMIN（不与常规占位值混用）', () => {
    const command = normalizeLiveBookingCommand(base({ streamerSphId: '' }), {
      canSpecifyOperator: true,
      actorName: '管理员甲',
      operatorFallback: '管理员',
      fallbackSphId: 'SPH_ADMIN',
    });
    expect(command.streamerSphId).toBe('SPH_ADMIN');
    // 数仓查询仍用原始输入（空），不能把占位值发去数仓
    expect(command.warehouseSphId).toBe('');
  });
});

describe('liveBookingInsertValues', () => {
  it('status 由流程决定，不被构造器改写；bookedBy 原样落库', () => {
    const command = normalizeLiveBookingCommand(base(), {
      canSpecifyOperator: false,
      actorName: '张三',
      operatorFallback: '运营',
    });

    expect(liveBookingInsertValues(command, 'pending_approval', 'u-1')).toMatchObject({
      status: 'pending_approval',
      bookedBy: 'u-1',
      operatorName: '张三',
      streamerSphId: 'sph-1',
      streamerNickname: '小鱼',
    });
  });
});

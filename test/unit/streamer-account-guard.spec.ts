import { detectWrongAccount } from '@server/modules/live-booking/streamer-account-guard';

describe('detectWrongAccount — 同名多账号选错号判定', () => {
  it('所选账号无有效开播、同名另有活号 → 判错并指向最近开播的活号', () => {
    const result = detectWrongAccount(
      [
        { sphId: 'sphDead', lastValidLive: null },
        { sphId: 'sphOld', lastValidLive: '2026-09-01' },
        { sphId: 'sphLive', lastValidLive: '2026-11-11' },
      ],
      'sphDead',
    );
    expect(result).toEqual({
      suggestedSphId: 'sphLive',
      suggestedLiveDate: '2026-11-11',
    });
  });

  it('所选账号有开播记录 → 放行（双号并行不误伤）', () => {
    const result = detectWrongAccount(
      [
        { sphId: 'sphA', lastValidLive: '2026-11-01' },
        { sphId: 'sphB', lastValidLive: '2026-11-10' },
      ],
      'sphA',
    );
    expect(result).toBeNull();
  });

  it('只有一个账号（含新人从未开播）→ 放行', () => {
    expect(
      detectWrongAccount([{ sphId: 'sphNew', lastValidLive: null }], 'sphNew'),
    ).toBeNull();
  });

  it('同名账号全都没开播过 → 放行', () => {
    const result = detectWrongAccount(
      [
        { sphId: 'sphA', lastValidLive: null },
        { sphId: 'sphB', lastValidLive: null },
      ],
      'sphA',
    );
    expect(result).toBeNull();
  });

  it('空 SphID（未签约新人手输昵称）→ 放行', () => {
    expect(
      detectWrongAccount([{ sphId: 'sphA', lastValidLive: '2026-11-01' }], ''),
    ).toBeNull();
  });

  it('所选账号不在同名返回里 → 放行（不做额外猜测）', () => {
    const result = detectWrongAccount(
      [{ sphId: 'sphA', lastValidLive: '2026-11-01' }],
      'sphUnknown',
    );
    expect(result).toBeNull();
  });
});

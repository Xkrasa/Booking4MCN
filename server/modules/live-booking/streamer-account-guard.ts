/** 数仓里同名主播可能对应多个 platform_code，这里只需要「该号近 90 天最后有效开播日」 */
export interface StreamerAccountLive {
  sphId: string;
  lastValidLive: string | null;
}

export interface WrongAccountPick {
  suggestedSphId: string;
  suggestedLiveDate: string;
}

/**
 * 同名多账号选错号的判定。
 *
 * 只有「所选账号近 90 天没有任何有效开播、且同名另有账号有有效开播」才判错：
 * 两个号都在开播（真·双号并行）时返回 null，不误伤。
 */
export function detectWrongAccount(
  accounts: StreamerAccountLive[],
  chosenSphId: string,
): WrongAccountPick | null {
  const chosen = (chosenSphId ?? '').trim();
  if (!chosen || accounts.length <= 1) return null;
  const self = accounts.find((a) => a.sphId === chosen);
  if (!self || self.lastValidLive) return null;

  const active = accounts.filter(
    (a) => a.sphId !== chosen && Boolean(a.lastValidLive),
  );
  if (active.length === 0) return null;

  const latest = active.reduce((best, cur) =>
    (cur.lastValidLive ?? '') > (best.lastValidLive ?? '') ? cur : best,
  );
  return {
    suggestedSphId: latest.sphId,
    suggestedLiveDate: latest.lastValidLive ?? '',
  };
}

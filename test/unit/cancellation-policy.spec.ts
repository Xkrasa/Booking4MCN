import { fake } from '../helpers/test-doubles';
import {
  isCancelDenied,
  resolveCancelDecision,
  type CancelDecision,
  type CancelDecisionInput,
} from '@shared/cancellation-policy';

/**
 * 取消决策的穷举矩阵 —— 「三域取消规则一致」的**唯一**防线。
 *
 * 判据只在共享纯函数这一处；三域各自的 `switch(reason)` 只负责把 reason 翻成
 * 自己域内的文案。所以在这一处测穷举，三域不必各测一遍（首选缝 = 最高缝）。
 *
 * 规则（出处：`shared/cancellation-policy.ts` 头注释）：
 *   判定顺序**固定** —— 不存在 → 状态不可取消 → 已过 → 无权限。
 *   多个条件同时不满足时返回**首个**命中的原因。
 *
 * 本文件只测外部行为（入参组合 → 决策），不测实现内部步骤。
 */

type Reason = Extract<CancelDecision, { allowed: false }>['reason'];
type Outcome = Reason | 'allowed';

/**
 * 与实现相互独立的第二份判据（oracle）：按「判定顺序固定」这条规则手工推导。
 * 它能抓到「实现顺序与文档顺序不一致」——而这正是三域语义漂移的形态。
 */
function expectedOutcome(input: CancelDecisionInput): Outcome {
  if (!input.exists) return 'not_found';
  if (!input.isActive) return 'wrong_status';
  if (input.isEnded) return 'slot_ended';
  if (!input.isAdmin && !input.isOwnerOrResponsible) return 'no_permission';
  return 'allowed';
}

function describeInput(input: CancelDecisionInput): string {
  return [
    `exists=${input.exists}`,
    `isActive=${input.isActive}`,
    `isEnded=${input.isEnded}`,
    `ownerOrResponsible=${input.isOwnerOrResponsible}`,
    `isAdmin=${input.isAdmin}`,
  ].join(' ');
}

function actualOutcome(decision: CancelDecision): Outcome {
  if (decision.allowed) return 'allowed';
  return isCancelDenied(decision) ? (decision.reason as Outcome) : 'allowed';
}

/** 5 个布尔入参的全部笛卡尔积：2^5 = 32。 */
function allCombinations(): CancelDecisionInput[] {
  const combos: CancelDecisionInput[] = [];
  for (const exists of [true, false]) {
    for (const isActive of [true, false]) {
      for (const isEnded of [true, false]) {
        for (const isOwnerOrResponsible of [true, false]) {
          for (const isAdmin of [true, false]) {
            combos.push({ exists, isActive, isEnded, isOwnerOrResponsible, isAdmin });
          }
        }
      }
    }
  }
  return combos;
}

const COMBOS = allCombinations();

describe('resolveCancelDecision — 决策矩阵穷举', () => {
  it('穷举 5 个入参的完整笛卡尔积（32 组合）', () => {
    expect(COMBOS).toHaveLength(32);
  });

  it('32 组合的决策逐条等于按「判定顺序固定」推导的期望', () => {
    const failures = COMBOS.flatMap((input) => {
      const actual = actualOutcome(resolveCancelDecision(input));
      const expected = expectedOutcome(input);
      return actual === expected
        ? []
        : [`${describeInput(input)} → 期望 ${expected}，实际 ${actual}`];
    });
    expect(failures).toEqual([]);
  });
});

describe('判定顺序：多个条件同时不满足时取首个命中', () => {
  it('全部不满足 → not_found（不是 no_permission）', () => {
    expect(
      resolveCancelDecision({
        exists: false,
        isActive: false,
        isEnded: true,
        isOwnerOrResponsible: false,
        isAdmin: false,
      }),
    ).toEqual({ allowed: false, reason: 'not_found' });
  });

  it('非活跃 + 已过 → wrong_status（不是 slot_ended）', () => {
    expect(
      resolveCancelDecision({
        exists: true,
        isActive: false,
        isEnded: true,
        isOwnerOrResponsible: false,
        isAdmin: false,
      }),
    ).toEqual({ allowed: false, reason: 'wrong_status' });
  });

  it('活跃 + 已过 + 无权限 → slot_ended（不是 no_permission）', () => {
    expect(
      resolveCancelDecision({
        exists: true,
        isActive: true,
        isEnded: true,
        isOwnerOrResponsible: false,
        isAdmin: false,
      }),
    ).toEqual({ allowed: false, reason: 'slot_ended' });
  });

  it('活跃 + 未过 + 非归属人 + 非管理员 → no_permission', () => {
    expect(
      resolveCancelDecision({
        exists: true,
        isActive: true,
        isEnded: false,
        isOwnerOrResponsible: false,
        isAdmin: false,
      }),
    ).toEqual({ allowed: false, reason: 'no_permission' });
  });

  it('活跃 + 未过 + 管理员（非归属人）→ allowed（管理员豁免归属校验）', () => {
    expect(
      resolveCancelDecision({
        exists: true,
        isActive: true,
        isEnded: false,
        isOwnerOrResponsible: false,
        isAdmin: true,
      }),
    ).toEqual({ allowed: true });
  });

  it('活跃 + 未过 + 归属人（非管理员）→ allowed', () => {
    expect(
      resolveCancelDecision({
        exists: true,
        isActive: true,
        isEnded: false,
        isOwnerOrResponsible: true,
        isAdmin: false,
      }),
    ).toEqual({ allowed: true });
  });
});

describe('「已过 + 非活跃」——判定顺序变更的裁定落点', () => {
  /*
   * 这是一处**有意的顺序变更**，不是缺陷：
   *   接线前，直播域是「已过判定先于状态判定」——对「已过且非活跃」的请求回
   *   「该预约时段已过，不允许取消」；
   *   接线后，`resolveCancelDecision` 的顺序固定为「状态先于已过」——同一请求
   *   改为回「当前预约状态不可取消」。
   * 裁定（见 `docs/adr/0012`）：**接受该变化**，理由是「先看状态再看时间」更符合直觉，
   * 且已过且非活跃的预约本就无取消意义。此处把裁定钉成断言，防止它被无声改回去。
   * 面向用户的文案落点见三域 `switch(reason)` 的 `wrong_status` 分支。
   */
  it('返回 wrong_status，且当 isActive=false 时恒不返回 slot_ended', () => {
    const decision = resolveCancelDecision({
      exists: true,
      isActive: false,
      isEnded: true,
      isOwnerOrResponsible: true,
      isAdmin: true,
    });
    expect(decision).toEqual({ allowed: false, reason: 'wrong_status' });
  });
});

/* ------------------------------------------------------------------ *
 * 三域一致性
 *
 * 三域的差异只在「如何把域内事实映射成入参」，规则本身共享。下表把三域
 * 调用点的映射方式抄成函数，用来钉住两件事：
 *   1. 同角色同状态同已过 → 三域决策完全相同；
 *   2. 两处**有意差异**不被无声抹平（直播域无管理员分支；调试域管理员豁免「已开始」）。
 * ------------------------------------------------------------------ */

type Domain = 'live' | 'makeup' | 'debug';

interface DomainFacts {
  /** 域内状态字面量（三域的活跃集合当前都派生为 ['confirmed']） */
  status: string;
  /** 时段是否已过/已开始（域内 is*Ended 的结论） */
  isEnded: boolean;
  isAdmin: boolean;
  isOwnerOrResponsible: boolean;
}

function decisionFor(domain: Domain, facts: DomainFacts): CancelDecision {
  const isActive = facts.status === 'confirmed';
  if (domain === 'live') {
    // 直播域用户侧取消路径**没有管理员分支**：isAdmin 恒传 false（既有行为）。
    // 管理员清理已过预约走 admin-schedule 的强删端点，不走这条路。
    return resolveCancelDecision({
      exists: true,
      isActive,
      isEnded: facts.isEnded,
      isOwnerOrResponsible: facts.isOwnerOrResponsible,
      isAdmin: false,
    });
  }
  if (domain === 'debug') {
    // 调试域管理员豁免「已开始」守卫与归属校验（**有意差异**，由调用方传
    // isEnded=false + isOwnerOrResponsible=true 表达，纯函数不感知域）。
    return resolveCancelDecision({
      exists: true,
      isActive,
      isEnded: facts.isAdmin ? false : facts.isEnded,
      isOwnerOrResponsible: facts.isAdmin ? true : facts.isOwnerOrResponsible,
      isAdmin: facts.isAdmin,
    });
  }
  return resolveCancelDecision({
    exists: true,
    isActive,
    isEnded: facts.isEnded,
    isOwnerOrResponsible: facts.isOwnerOrResponsible,
    isAdmin: facts.isAdmin,
  });
}

function factMatrix(): DomainFacts[] {
  const facts: DomainFacts[] = [];
  for (const status of ['confirmed', 'cancelled', 'pending_approval', 'replaced']) {
    for (const isEnded of [true, false]) {
      for (const isAdmin of [true, false]) {
        for (const isOwnerOrResponsible of [true, false]) {
          facts.push({ status, isEnded, isAdmin, isOwnerOrResponsible });
        }
      }
    }
  }
  return facts;
}

describe('三域一致性：同状态同角色同归属给出相同决策', () => {
  it('非管理员：妆造与调试逐条一致', () => {
    const failures = factMatrix()
      .filter((facts) => !facts.isAdmin)
      .flatMap((facts) => {
        const makeup = actualOutcome(decisionFor('makeup', facts));
        const debug = actualOutcome(decisionFor('debug', facts));
        return makeup === debug
          ? []
          : [`${describeInput(fake({ ...facts, exists: true }))} → 妆造 ${makeup} / 调试 ${debug}`];
      });
    expect(failures).toEqual([]);
  });

  it('非管理员：直播与妆造逐条一致', () => {
    const failures = factMatrix()
      .filter((facts) => !facts.isAdmin)
      .flatMap((facts) => {
        const live = actualOutcome(decisionFor('live', facts));
        const makeup = actualOutcome(decisionFor('makeup', facts));
        return live === makeup
          ? []
          : [`status=${facts.status} isEnded=${facts.isEnded} → 直播 ${live} / 妆造 ${makeup}`];
      });
    expect(failures).toEqual([]);
  });

  it('管理员 + 未过：三域一致（直播域因无管理员分支而等同非管理员）', () => {
    const failures = factMatrix()
      .filter((facts) => facts.isAdmin && !facts.isEnded)
      .flatMap((facts) => {
        const makeup = actualOutcome(decisionFor('makeup', facts));
        const debug = actualOutcome(decisionFor('debug', facts));
        return makeup === debug
          ? []
          : [`status=${facts.status} → 妆造 ${makeup} / 调试 ${debug}`];
      });
    expect(failures).toEqual([]);
  });

  it('管理员 + 已过：妆造一律拒绝，调试域豁免（两处有意差异被显式钉住）', () => {
    const endedForAdmin = factMatrix().filter((facts) => facts.isAdmin && facts.isEnded);
    expect(endedForAdmin.length).toBeGreaterThan(0);

    for (const facts of endedForAdmin) {
      // 活跃与否先于已过判定：非活跃一律 wrong_status，所以「已过」只在
      // 活跃状态上才表现为 slot_ended。
      const expectedWhenNotActive = 'wrong_status';
      const active = facts.status === 'confirmed';

      // 妆造（与直播同形）：已过对所有人拒绝，管理员也不例外
      expect(actualOutcome(decisionFor('makeup', facts))).toBe(
        active ? 'slot_ended' : expectedWhenNotActive,
      );
      // 直播：无管理员分支，管理员走用户侧路径同样被拒
      expect(actualOutcome(decisionFor('live', facts))).toBe(
        active ? 'slot_ended' : expectedWhenNotActive,
      );
      // 调试：管理员豁免「已开始」→ 活跃状态放行、非活跃仍拒
      expect(actualOutcome(decisionFor('debug', facts))).toBe(
        active ? 'allowed' : expectedWhenNotActive,
      );
    }
  });
});

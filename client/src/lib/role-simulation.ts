/**
 * 管理员「角色视角模拟」的全局状态（需求：管理员权限太大，需要进入其他角色的
 * 权限下查看效果、发现问题）。
 *
 * 设计要点（与「以运营身份预演」分工明确）：
 * - 本模块是**纯前端一层**：只影响界面渲染。全部角色判定都收口在
 *   `useMyRoles` → `useMyUserProfile`（见 `hooks/use-user-profile.ts`），
 *   因此导航、页签、按钮的角色分支会自动跟随模拟角色；
 * - 模拟态下**写操作被统一阻止**（axios 请求拦截器：非 GET 一律拒绝），
 *   避免「模拟视角」产生真实数据；
 * - 要看「运营提交会不会被后端拦、拦在哪一步」，用「以运营身份预演」
 *   （服务端 dry-run，见三域创建接口的 `preview` 字段）——那不会产生数据；
 * - 状态存 sessionStorage：刷新不丢、关标签页自动退出。
 */
import { apiClient as axiosForBackend } from '@/lib/api-client';
import type { InternalAxiosRequestConfig } from 'axios';
import type { UserRole } from '@shared/user-profile';

/** 可模拟的业务角色（`admin` = 真实身份，不构成「模拟」，退出模拟即回到它） */
export type SimulatedRole = Exclude<UserRole, 'admin'>;

/** 可模拟的角色清单（顶部切换器与模拟横幅共用同一份文案） */
export const SIMULATED_ROLE_OPTIONS: ReadonlyArray<{
  value: SimulatedRole;
  label: string;
}> = [
  { value: 'operator', label: '运营' },
  { value: 'makeup_artist', label: '妆造师' },
  { value: 'debug_technician', label: '调试师' },
  { value: 'branch_viewer', label: '分公司查看者' },
  { value: 'team_leader', label: '团队长' },
];

const STORAGE_KEY = 'role-simulation';

export const SIMULATION_WRITE_BLOCKED_MESSAGE =
  '模拟视角下不可执行写操作（仅界面预览）；如需验证提交会被如何拦截，请用「以运营身份预演」';

export function isSimulatedRole(value: unknown): value is SimulatedRole {
  return SIMULATED_ROLE_OPTIONS.some((option) => option.value === value);
}

export function simulatedRoleLabel(role: SimulatedRole): string {
  return SIMULATED_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role;
}

function readStoredRole(): SimulatedRole | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    return isSimulatedRole(raw) ? raw : null;
  } catch {
    // 隐私模式等 storage 不可用：仅内存生效
    return null;
  }
}

let simulatedRole: SimulatedRole | null =
  typeof window === 'undefined' ? null : readStoredRole();
const listeners = new Set<() => void>();

export function getSimulatedRole(): SimulatedRole | null {
  return simulatedRole;
}

export function subscribeSimulation(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setSimulatedRole(role: SimulatedRole | null): void {
  if (simulatedRole === role) return;
  simulatedRole = role;
  try {
    if (role) window.sessionStorage.setItem(STORAGE_KEY, role);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上：storage 不可用时静默降级
  }
  for (const listener of listeners) listener();
}

/**
 * 「模拟是否被允许」的运行时标记：只有**真实身份是管理员**时才允许模拟生效。
 *
 * 由 `useMyUserProfile` 在拿到后端 profile 后同步（见 `hooks/use-user-profile.ts`）。
 * 默认 false（profile 未返回前拦截器放行——此时页面还在骨架屏，没有可点的写操作）。
 *
 * 这条守卫防的是「管理员在同一标签页开了模拟 → 退出登录 → 换普通运营登录」：
 * sessionStorage 里的模拟值仍在，若不校验身份，运营的写操作会被拦截器误拦。
 */
let simulationAllowed = false;

export function setSimulationAllowed(allowed: boolean): void {
  simulationAllowed = allowed;
}

export function isSimulationAllowed(): boolean {
  return simulationAllowed;
}

/**
 * 模拟态下的写操作阻断错误（`extractApiErrorMessage` 会原样透出 message）。
 *
 * **必须携带 `config`**：平台在响应错误拦截器里读 `err.config.meta?.autoJumpToLogin`
 * （见 `getAxiosForBackend.js`），缺 config 时它会抛 TypeError 覆盖掉本错误——
 * 用户看到的就是「Cannot read properties of undefined (reading 'meta')」。
 * 2026-09-29 的 e2e 走查（`test/e2e-ui/role-simulation.spec.ts`）抓住过这一点。
 */
export class SimulationWriteBlockedError extends Error {
  readonly config: InternalAxiosRequestConfig | undefined;

  constructor(config?: InternalAxiosRequestConfig) {
    super(SIMULATION_WRITE_BLOCKED_MESSAGE);
    this.name = 'SimulationWriteBlockedError';
    this.config = config;
  }
}

declare global {
  interface Window {
    __roleSimulationInterceptorInstalled?: boolean;
  }
}

/**
 * 写操作拦截：模拟态下非 GET 请求在**发出前**被拒。
 *
 * `axiosForBackend` 是平台共享单例，这里注册一次即可覆盖全部业务请求；
 * 用 window 标记防止 HMR / 重复 import 叠加拦截器。
 */
if (
  typeof window !== 'undefined' &&
  !window.__roleSimulationInterceptorInstalled
) {
  window.__roleSimulationInterceptorInstalled = true;
  axiosForBackend.interceptors.request.use((config) => {
    if (!isSimulationAllowed() || !getSimulatedRole()) return config;
    const method = (config.method ?? 'get').toLowerCase();
    if (method !== 'get') {
      return Promise.reject(new SimulationWriteBlockedError(config));
    }
    return config;
  });
}

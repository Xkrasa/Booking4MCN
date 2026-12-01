import { useMyRealProfile, useSimulatedRole } from './use-user-profile';

/**
 * 管理员「以运营身份预演」入口可见性：
 * 基于真实身份（不受角色模拟影响）判断；模拟态下写操作已被统一阻止，预演入口一并隐藏，
 * 避免「点了被拦」的循环提示。
 */
export function useCanPreviewAsOperator(): boolean {
  const realProfile = useMyRealProfile();
  const simulatedRole = useSimulatedRole();
  const isRealAdmin = Boolean((realProfile.data?.roles ?? []).includes('admin'));
  return isRealAdmin && !simulatedRole;
}

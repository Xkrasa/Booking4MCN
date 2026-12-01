import { toast } from 'sonner';

const GENERIC_SERVER_MESSAGES = new Set(['成功', '操作成功', '提交成功', '保存成功']);

/**
 * 归一化写操作成功提示：
 * - 优先保留服务端返回的领域详情（如豁免场次、释放预约数），但去掉末尾感叹号/句号；
 * - 若服务端仅返回泛化词（如「操作成功」）或空值，则回退为明确的动宾短句；
 * - 支持 `id` 去重，防止连续点击叠加多条同源 toast。
 */
export function notifyActionSuccess(
  serverMessage: string | undefined | null,
  fallback = '操作已完成',
  options?: { id?: string; description?: string },
): void {
  const cleaned = serverMessage?.trim().replace(/[！!。]+$/, '') ?? '';
  const text =
    cleaned && !GENERIC_SERVER_MESSAGES.has(cleaned) ? cleaned : fallback;

  toast.success(text, {
    ...(options?.id ? { id: options.id } : {}),
    ...(options?.description ? { description: options.description } : {}),
  });
}

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * FieldChip — 类别标签统一组件（三档制配方）
 *
 * 配方：`bg-{f}-50/80`（chip 底）+ `border-{f}-200`（chip 边）+ `text-{f}-700`（chip 字），
 * 色相一律走 tone 令牌家族（字面值口径见 docs/adr/0007-tone-tokens-are-literal-and-self-owned.md）。
 * 语义纪律：颜色编码「这是什么类别/状态」，不做装饰。
 *
 * 新增类别 → 先在 client/src/tailwind-theme.css 的 @theme 建三档 tone 家族
 * （并在 test/unit/design-tokens.spec.ts 登记），再在此加一行映射。
 * 禁止裸色阶类名；微字号场景用 className 覆写（tailwind-merge 会去重基线 text-xs）。
 */
export type FieldChipFamily =
  | 'external'
  | 'group'
  | 'type-trial'
  | 'type-video'
  | 'type-online'
  | 'confirmed'
  | 'ok'
  | 'attention'
  | 'breach'
  | 'danger'
  | 'neutral';

/** 家族 → 三档制类名。测试 test/unit/field-chip.spec.ts 守护其配方形状。 */
export const FAMILY_CLASSES: Record<FieldChipFamily, string> = {
  external: 'bg-tone-external-50/80 border-tone-external-200 text-tone-external-700',
  group: 'bg-tone-group-50/80 border-tone-group-200 text-tone-group-700',
  'type-trial': 'bg-tone-type-trial-50/80 border-tone-type-trial-200 text-tone-type-trial-700',
  'type-video': 'bg-tone-type-video-50/80 border-tone-type-video-200 text-tone-type-video-700',
  'type-online': 'bg-tone-type-online-50/80 border-tone-type-online-200 text-tone-type-online-700',
  confirmed: 'bg-tone-confirmed-50/80 border-tone-confirmed-200 text-tone-confirmed-700',
  ok: 'bg-tone-ok-50/80 border-tone-ok-200 text-tone-ok-700',
  attention: 'bg-tone-attention-50/80 border-tone-attention-200 text-tone-attention-700',
  breach: 'bg-tone-breach-50/80 border-tone-breach-200 text-tone-breach-700',
  danger: 'bg-tone-danger-50/80 border-tone-danger-200 text-tone-danger-700',
  neutral: 'bg-tone-neutral-50/80 border-tone-neutral-200 text-tone-neutral-700',
};

export function FieldChip({
  family,
  className,
  children,
}: {
  family: FieldChipFamily;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      data-slot="field-chip"
      className={cn(
        'inline-flex shrink-0 items-center rounded-sm border px-1.5 py-0.5 text-xs leading-4 font-medium whitespace-nowrap',
        FAMILY_CLASSES[family],
        className,
      )}
    >
      {children}
    </span>
  );
}

import type { FC } from 'react';
import {
  formatDebugSlotLabel,
  formatDebugSlotNumber,
  getDebugSlotTimeRange,
} from '@shared/debug-booking';

interface DebugSlotLabelProps {
  slotIndex: number;
  /**
   * `inline`（默认）= 单行 `第3档 17:00-18:00`；
   * `stacked` = 档号与时段上下两行，供窄列（档期板表头）使用。
   */
  variant?: 'inline' | 'stacked';
  className?: string;
}

/**
 * 调试档期的展示标签：**档号 + 时段**。显示档期一律用它，不要自己拼「第N档」。
 *
 * **为什么要有组件而不是各处自己拼**：档期的时段来自 `DEBUG_SLOT_MINUTES`（唯一真相源）。
 * 自己拼档号、或从展示串 `DEBUG_SLOTS[].name` 里按空格拆时段，都会在档期定义变动时
 * 静默漂移——`shared/debug-booking.ts` 的 `formatDebugSlotLabel` 注释里有同样的告诫。
 * 多一处自拼实现，就多一处「档期板说 15:00、别处说 16:00」的机会。
 *
 * 本组件**不含判定逻辑**：文本全部来自共享层，`variant` 只决定排布。
 * 未知档号由共享层返回空串，此处直接不渲染——不出现空括号或 `undefined`。
 */
const DebugSlotLabel: FC<DebugSlotLabelProps> = ({
  slotIndex,
  variant = 'inline',
  className,
}) => {
  const range = getDebugSlotTimeRange(slotIndex);
  if (!range) return null;

  if (variant === 'stacked') {
    return (
      <span className={className}>
        <span className="block">{formatDebugSlotNumber(slotIndex)}</span>
        <span className="block font-sans font-normal tabular-nums text-muted-foreground">
          {range}
        </span>
      </span>
    );
  }

  return <span className={className}>{formatDebugSlotLabel(slotIndex)}</span>;
};

export default DebugSlotLabel;

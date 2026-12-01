import type { ReactNode } from 'react';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface HintTooltipProps {
  /** 提示文案；为空时直接透传子节点，不挂载额外弹层 */
  content?: ReactNode;
  children: ReactNode;
  /** 禁用按钮的 pointer-events 会阻断悬停事件，置 true 时外包一层 inline-flex 承接触发 */
  wrapDisabled?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  contentClassName?: string;
}

/**
 * 轻量提示浮层：替代纯图标按钮与禁用态上的原生 `title` 属性，统一键盘聚焦与触屏/桌面端展示。
 */
export function HintTooltip({
  content,
  children,
  wrapDisabled = false,
  side = 'top',
  contentClassName,
}: HintTooltipProps) {
  if (!content) {
    return <>{children}</>;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {wrapDisabled ? <span className="inline-flex">{children}</span> : children}
      </TooltipTrigger>
      <TooltipContent
        side={side}
        className={cn('max-w-xs text-xs', contentClassName)}
      >
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

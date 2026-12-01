import React from 'react';
import { Check, Clock, AlertTriangle, X } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 直播/妆造预约状态全集（LiveBookingStatus ∪ MakeupBookingStatus） */
export type StatusDotStatus =
  | 'confirmed'
  | 'pending_approval'
  | 'replaced'
  | 'cancelled';

const STATUS_CONFIG: Record<
  StatusDotStatus,
  {
    icon: React.ComponentType<{ className?: string }>;
    dot: string;
    bg: string;
    text: string;
    border: string;
    label: string;
  }
> = {
  confirmed: {
    icon: Check,
    dot: 'bg-tone-confirmed-600',
    bg: 'bg-tone-confirmed-50/80',
    text: 'text-tone-confirmed-950',
    border: 'border-tone-confirmed-200/70',
    label: '已确认',
  },
  pending_approval: {
    icon: Clock,
    dot: 'bg-tone-attention-600',
    bg: 'bg-tone-attention-50/85',
    text: 'text-tone-attention-800',
    border: 'border-tone-attention-200/80',
    label: '待审批',
  },
  replaced: {
    icon: AlertTriangle,
    dot: 'bg-destructive',
    bg: 'bg-destructive/10',
    text: 'text-destructive',
    border: 'border-destructive/20',
    label: '被替换',
  },
  cancelled: {
    icon: X,
    dot: 'bg-muted-foreground/60',
    bg: 'bg-muted/50',
    text: 'text-muted-foreground',
    border: 'border-border/60',
    label: '已取消',
  },
};

/** 未知状态兑底：中性灰，不误标为已确认（与 shared/booking-status-labels 未知值原样口径一致） */
const UNKNOWN_CONFIG: (typeof STATUS_CONFIG)[StatusDotStatus] = {
  icon: Clock,
  dot: 'bg-muted-foreground/60',
  bg: 'bg-muted/50',
  text: 'text-muted-foreground',
  border: 'border-border/60',
  label: '未知',
};

interface StatusDotProps {
  status: string;
  label?: string;
  className?: string;
  showIcon?: boolean;
}

/**
 * 状态微标：沉静底色 + 6px 语义圆点/微图标（AGENTS.md V2.0 精工范式），
 * 兼顾无障碍（图形+色彩双通道表达）：已确认=蓝(对勾)、待审=琥珀(时钟)、被替换=红(警告)、已取消=灰(叉号)。
 */
export const StatusDot: React.FC<StatusDotProps> = ({
  status,
  label,
  className,
  showIcon = true,
}) => {
  const config = STATUS_CONFIG[status as StatusDotStatus] ?? UNKNOWN_CONFIG;
  const IconComponent = config.icon;

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold border select-none',
        config.bg,
        config.text,
        config.border,
        className,
      )}
    >
      {showIcon ? (
        <IconComponent className="size-3 shrink-0 opacity-80" />
      ) : (
        <span className={cn('size-1.5 rounded-full shrink-0', config.dot)} />
      )}
      <span>{label ?? config.label}</span>
    </span>
  );
};

export default StatusDot;

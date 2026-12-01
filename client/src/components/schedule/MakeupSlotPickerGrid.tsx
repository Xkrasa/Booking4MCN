import type { ReactNode } from 'react';
import { Wrench } from 'lucide-react';
import { FieldChip } from '@/components/business-ui/field-chip';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface MakeupSlotMaintenanceInfo {
  label: string;
  rangeText?: string;
  reason?: string;
  contactPerson?: string;
}

export interface MakeupSlotOccupantInfo {
  /** 主展示行（如「已约 · 小桃」或「妆造师：小美」） */
  summary: string;
  /** 次要展示行（如关联主播与效果备注） */
  detailLines?: string[];
  /** 右上角类型徽标（如新人试播 / 短视频 FieldChip） */
  typeChip?: ReactNode;
  /** 底部履约考勤徽标 */
  footerBadge?: ReactNode;
}

export interface MakeupSlotItemState {
  slotIndex: number;
  slotName: string;
  selected: boolean;
  disabled: boolean;
  recommended?: boolean;
  outOfWindow?: boolean;
  startedBlocked?: boolean;
  maintenance?: MakeupSlotMaintenanceInfo;
  occupant?: MakeupSlotOccupantInfo;
  title?: string;
  availableLabel?: string;
}

interface MakeupSlotPickerGridProps {
  slots: MakeupSlotItemState[];
  onSelect: (slotIndex: number) => void;
  /** 响应式列数布局，如直播向导 3 列或妆造页 5 列 */
  columnsClassName?: string;
  loading?: boolean;
  loadingSkeletonCount?: number;
}

/** 共享妆造 5 档卡片网格（无状态纯展示，供直播联动画妆与妆造预约页复用） */
export function MakeupSlotPickerGrid({
  slots,
  onSelect,
  columnsClassName = 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3',
  loading = false,
  loadingSkeletonCount = 5,
}: MakeupSlotPickerGridProps) {
  if (loading) {
    return (
      <div
        data-slot="makeup-slot-picker-grid"
        className={cn('grid', columnsClassName)}
        aria-busy="true"
      >
        {Array.from({ length: loadingSkeletonCount }).map((_, idx) => (
          <Skeleton key={idx} className="min-h-[68px] rounded-md" />
        ))}
      </div>
    );
  }

  return (
    <div data-slot="makeup-slot-picker-grid" className={cn('grid', columnsClassName)}>
      {slots.map((slot) => {
        const {
          slotIndex,
          slotName,
          selected,
          disabled,
          recommended,
          outOfWindow,
          startedBlocked,
          maintenance,
          occupant,
          title,
          availableLabel = '空闲可选',
        } = slot;
        const isGreyBlocked = Boolean(outOfWindow || startedBlocked) && !maintenance && !occupant;

        const buttonEl = (
          <button
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onSelect(slotIndex)}
            className={cn(
              'w-full rounded-md border p-2.5 text-left transition-colors min-h-[68px] flex flex-col justify-between gap-1.5',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
              maintenance
                ? 'maintenance-stripes border-border text-muted-foreground cursor-not-allowed'
                : isGreyBlocked
                  ? 'bg-muted/40 border-border text-muted-foreground cursor-not-allowed'
                  : occupant && selected
                    ? 'bg-tone-attention-50 border-primary text-tone-attention-950 ring-2 ring-ring shadow-2xs'
                    : occupant
                      ? 'bg-tone-attention-50/80 border-tone-attention-200/80 text-tone-attention-950 ' +
                        (disabled ? 'cursor-not-allowed' : 'hover:border-tone-neutral-400 cursor-pointer')
                      : selected
                        ? 'bg-primary border-primary text-primary-foreground shadow-2xs'
                        : 'bg-card border-border hover:border-tone-neutral-400',
            )}
          >
            <div className="flex items-start justify-between gap-1.5 w-full">
              <span className="text-xs font-semibold font-sans tabular-nums leading-tight">
                {slotName}
                {recommended && (
                  <span
                    className={cn(
                      'ml-1.5 text-xs font-sans font-semibold',
                      selected && !occupant ? 'text-tone-attention-200' : 'text-tone-attention-700',
                    )}
                  >
                    推荐
                  </span>
                )}
              </span>
              {maintenance ? (
                <FieldChip family="neutral" className="text-xs font-semibold gap-0.5 px-1.5 py-0">
                  <Wrench className="size-3" />
                  维保中
                </FieldChip>
              ) : (
                occupant?.typeChip ?? null
              )}
            </div>

            {maintenance ? (
              <div className="space-y-0.5 text-xs text-muted-foreground">
                <div>
                  {maintenance.label}
                  {maintenance.rangeText ? `（${maintenance.rangeText}）` : ''}
                </div>
                {maintenance.reason && (
                  <div className="truncate">
                    原因：{maintenance.reason}
                  </div>
                )}
                {maintenance.contactPerson && (
                  <div>负责人：{maintenance.contactPerson}</div>
                )}
              </div>
            ) : occupant ? (
              <div className="space-y-0.5 text-xs">
                <div className="truncate">{occupant.summary}</div>
                {occupant.detailLines?.map((line, idx) => (
                  <div key={idx} className="truncate text-tone-neutral-700">
                    {line}
                  </div>
                ))}
                {occupant.footerBadge && <div className="pt-0.5">{occupant.footerBadge}</div>}
              </div>
            ) : outOfWindow ? (
              <span className="text-xs">开播前 2 小时外</span>
            ) : startedBlocked ? (
              <span className="text-xs">该时段已过</span>
            ) : (
              <span
                className={cn(
                  'text-xs',
                  selected ? 'text-tone-neutral-200' : 'text-muted-foreground',
                )}
              >
                {availableLabel}
              </span>
            )}
          </button>
        );

        if (title) {
          return (
            <Tooltip key={slotIndex}>
              <TooltipTrigger asChild>
                <span className="flex">{buttonEl}</span>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs whitespace-pre-line">{title}</TooltipContent>
            </Tooltip>
          );
        }

        return (
          <span key={slotIndex} className="flex">
            {buttonEl}
          </span>
        );
      })}
    </div>
  );
}

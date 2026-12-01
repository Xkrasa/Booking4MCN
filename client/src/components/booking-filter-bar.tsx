import { cn } from '@/lib/utils';

export interface BookingFilterOption<T extends string = string> {
  value: T;
  label: string;
}

interface BookingFilterBarProps<T extends string> {
  options: readonly BookingFilterOption<T>[];
  value: T | '';
  onChange: (value: T) => void;
  ariaLabel?: string;
  buttonClassName?: string;
  className?: string;
}

/** 统一顶部筛选/周期快捷切换按钮组 */
export function BookingFilterBar<T extends string>({
  options,
  value,
  onChange,
  ariaLabel = '预约状态筛选',
  buttonClassName,
  className,
}: BookingFilterBarProps<T>) {
  return (
    <div className={cn('flex flex-wrap gap-2', className)} role="group" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'rounded-md px-2.5 py-1 text-xs font-medium transition-colors border',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
              active
                ? 'bg-primary text-primary-foreground border-primary font-semibold shadow-2xs'
                : 'bg-card text-tone-neutral-600 border-border hover:text-foreground hover:bg-muted/50',
              buttonClassName,
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

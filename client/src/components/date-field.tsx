import { useState, type FC } from 'react';
import dayjs from 'dayjs';
import { zhCN } from 'date-fns/locale';
import { CalendarIcon } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { Calendar } from '@client/src/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@client/src/components/ui/popover';
import { cn } from '@client/src/lib/utils';

interface DateFieldProps {
  /** YYYY-MM-DD 字符串 */
  value: string;
  onChange: (value: string) => void;
  id?: string;
  placeholder?: string;
  className?: string;
  /** 返回 true 的日期置灰不可选（参数为 YYYY-MM-DD） */
  disabledDate?: (value: string) => boolean;
}

export const DateField: FC<DateFieldProps> = ({
  value,
  onChange,
  id,
  placeholder = '选择日期',
  className,
  disabledDate,
}) => {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          className={cn('justify-start font-normal', className)}
        >
          <CalendarIcon className="size-4" />
          {value || placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={value ? dayjs(value).toDate() : undefined}
          onSelect={(d: Date | undefined) => {
            // 单选模式下再点一次「已选中」的日期，日历会给 undefined（等于反选）。
            // 值保持不动（本组件受控于 value），但面板**必须关**——
            // 否则用户点自己已选的那天会看到面板纹丝不动，以为点击没生效。
            if (d) onChange(dayjs(d).format('YYYY-MM-DD'));
            setOpen(false);
          }}
          disabled={
            disabledDate
              ? (d: Date) => disabledDate(dayjs(d).format('YYYY-MM-DD'))
              : undefined
          }
          locale={zhCN}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  );
};

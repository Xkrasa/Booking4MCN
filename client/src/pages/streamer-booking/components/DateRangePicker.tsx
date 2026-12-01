import { useState } from 'react';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { toast } from 'sonner';
import { CalendarIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { getNextWeekMonday, getCurrentWeekMonday, getBeijingDateStr, shiftDateStr } from '@shared/booking-window';
import { generateDatesFromTemplate } from '@shared/booking-grid';
import type { SystemSettings } from '@shared/system-settings';

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** rolling 覆盖的所有未来自然周；管理员历史补录周另行追加，不能挤掉未来候选周。 */
export function getBookingWeekMondays(
  settings: Pick<SystemSettings, 'bookingWindowMode' | 'rollingWindowDays'>,
  isAdmin: boolean,
  now = new Date(),
): string[] | undefined {
  const thisMonday = getCurrentWeekMonday(now);
  const nextMonday = getNextWeekMonday(now);
  const weeks = [thisMonday];
  if (settings.bookingWindowMode === 'rolling_days') {
    const endDate = shiftDateStr(
      getBeijingDateStr(now),
      Math.max(0, settings.rollingWindowDays - 1),
    );
    const lastMonday = getCurrentWeekMonday(new Date(`${endDate}T12:00:00+08:00`));
    for (let cursor = nextMonday; cursor <= lastMonday; cursor = shiftDateStr(cursor, 7)) {
      weeks.push(cursor);
    }
  } else {
    if (!isAdmin) return undefined;
    weeks.push(nextMonday);
  }
  if (!isAdmin) return weeks;
  for (let i = 1; i <= 12; i++) {
    weeks.push(dayjs(thisMonday).subtract(i, 'week').format('YYYY-MM-DD'));
  }
  return weeks;
}

export function getBookingWeekLabel(monday: string, index: number, now = new Date()): string {
  if (monday === getCurrentWeekMonday(now)) return '本周';
  if (monday === getNextWeekMonday(now)) return '下一周';
  return monday < getCurrentWeekMonday(now) ? '历史周' : `未来周 ${index + 1}`;
}

interface DateRangePickerProps {
  dates: Date[];
  onDatesChange: (dates: Date[]) => void;
  isDateBookable: (dateStr: string) => boolean;
  /** rolling 模式下禁用周不显示周滚动的「周五开放」提示。 */
  isRollingWindow?: boolean;
  /** 候选周的周一（YYYY-MM-DD）。不传则退化为「本周 + 下一周」两档（妆造等常规口径）。 */
  weekMondays?: readonly string[];
}

/**
 * 三阶段日期选择弹窗：① 选周（本周/下一周，可经 weekMondays 注入更多候选）→ ② 选周几 → ③ 确认日期表 + 日历手动补充。
 * 受控组件：dates 由父组件持有，内部仅管理弹窗开关与选择阶段状态。
 * 候选周与「某天是否可约」都由父组件注入（weekMondays / isDateBookable），本组件不含业务口径。
 */
export function DateRangePicker({
  dates,
  onDatesChange,
  isDateBookable,
  weekMondays,
  isRollingWindow = false,
}: DateRangePickerProps) {
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  // 选中的多个周的周一（周标识），先选周
  const [selectedWeeks, setSelectedWeeks] = useState<Dayjs[]>([]);
  // 勾选的周几模板（0=周一 … 6=周日），应用到所有选中的周
  const [weekdayTemplate, setWeekdayTemplate] = useState<Set<number>>(new Set());
  // 日期选择阶段：weeks=先选周，weekdays=选周几，confirm=确认日期表
  const [dateStep, setDateStep] = useState<'weeks' | 'weekdays' | 'confirm'>('weeks');

  // 候选周列表：默认「本周 + 下一周」两档；管理员补录历史周经该注入口传入。
  // 未开放的周照旧列出但禁用；仅周滚动模式显示「周五 16:00 开放」。
  const weekOptions: Dayjs[] = (
    weekMondays ?? [getCurrentWeekMonday(), getNextWeekMonday()]
  ).map((monday) => dayjs(monday).startOf('day'));

  // 该周是否被选中
  const isWeekSelected = (weekStart: Dayjs) =>
    selectedWeeks.some((w) => w.isSame(weekStart, 'day'));

  // 勾选/取消一个周
  const toggleWeek = (weekStart: Dayjs) => {
    setSelectedWeeks((prev) =>
      prev.some((w) => w.isSame(weekStart, 'day'))
        ? prev.filter((w) => !w.isSame(weekStart, 'day'))
        : [...prev, weekStart],
    );
  };

  // 选完周 -> 进入周几阶段
  const confirmWeeks = () => {
    if (selectedWeeks.length === 0) {
      toast.info('请先选择至少一个周');
      return;
    }
    setWeekdayTemplate(new Set());
    onDatesChange([]);
    setDateStep('weekdays');
  };

  // 返回改周
  const backToWeeks = () => {
    setDateStep('weeks');
  };

  // 选完周几 -> 进入确认日期表
  const goToConfirm = () => {
    if (weekdayTemplate.size === 0) {
      toast.info('请先选择至少一个周几');
      return;
    }
    setDateStep('confirm');
  };

  // 确认页返回改周几（保留已生成日期）
  const backToWeekdays = () => {
    setDateStep('weekdays');
  };

  // 周几勾选：切换模板，并从「选中周 × 模板」重新生成 dates
  const toggleWeekday = (weekday: number) => {
    setWeekdayTemplate((prev) => {
      const next = new Set(prev);
      if (next.has(weekday)) next.delete(weekday);
      else next.add(weekday);
      onDatesChange(
        generateDatesFromTemplate(selectedWeeks, next)
          .filter(isDateBookable)
          .map((date) => dayjs(date).toDate()),
      );
      return next;
    });
  };

  // 该周几是否已在模板中
  const isWeekdayActive = (weekday: number) => weekdayTemplate.has(weekday);

  // 从已生成日期中移除某一天
  const removeDate = (key: string) => {
    onDatesChange(dates.filter((d) => dayjs(d).format('YYYY-MM-DD') !== key));
  };

  // 清空：重置周、周几模板、日期，回到选周阶段
  const clearDates = () => {
    setSelectedWeeks([]);
    setWeekdayTemplate(new Set());
    onDatesChange([]);
    setDateStep('weeks');
  };

  return (
    <Popover open={datePopoverOpen} onOpenChange={setDatePopoverOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="w-full justify-start font-normal">
          <CalendarIcon className="size-4" />
          {dates.length === 0
            ? '选择日期'
            : dates.length === 1
              ? dayjs(dates[0]).format('YYYY-MM-DD')
              : `已选 ${dates.length} 天`}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[320px] p-0" align="start">
        <div className="p-3 space-y-3">
          {dateStep === 'weeks' ? (
            <>
              {/* 阶段一：候选周由父组件注入；rolling 由未来自然周组成，周滚动含本周与下一周。 */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold">① 选择周（可多选）</p>
                <div className="space-y-1 max-h-60 overflow-y-auto pr-0.5">
                  {weekOptions.map((ws, index) => {
                    const mondayStr = ws.format('YYYY-MM-DD');
                    const active = isWeekSelected(ws);
                    // 滚动窗口可能只覆盖某周的后几天：周级只看是否还有合法日期，逐日口径留在下方过滤
                    const bookableDates = Array.from({ length: 7 }, (_, i) =>
                      ws.add(i, 'day').format('YYYY-MM-DD'),
                    ).filter(isDateBookable);
                    const disabled = bookableDates.length === 0;
                    return (
                      <button
                        key={ws.format('YYYY-MM-DD')}
                        type="button"
                        disabled={disabled}
                        onClick={() => toggleWeek(ws)}
                        className={`w-full flex items-center justify-between rounded-md border px-3 py-2 text-xs transition-colors ${
                          active
                            ? 'border-primary bg-accent text-accent-foreground'
                            : disabled
                              ? 'border-border bg-muted/40 text-muted-foreground cursor-not-allowed'
                              : 'border-border hover:bg-accent/50'
                        }`}
                      >
                        {/* 更远的未来周避开「下一周」子串，防止与现有 e2e 的下一周定位器碰撞。 */}
                        <span className="font-medium">
                          {getBookingWeekLabel(mondayStr, index)}
                        </span>
                        <span className="flex items-center gap-2">
                          {disabled && !isRollingWindow && (
                            <span className="text-muted-foreground">
                              周五 16:00 开放
                            </span>
                          )}
                          <span>
                            {ws.format('MM/DD')} - {ws.add(6, 'day').format('MM/DD')}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <Button
                  size="sm"
                  className="w-full mt-1"
                  onClick={confirmWeeks}
                  disabled={selectedWeeks.length === 0}
                >
                  下一步：选择周几
                </Button>
              </div>
            </>
          ) : dateStep === 'weekdays' ? (
            <>
              {/* 阶段二：选完周后选周几（暂不显示日期明细） */}
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold">
                  ② 选择周几（应用到已选 {selectedWeeks.length} 个周）
                </p>
                <Button size="sm" variant="ghost" onClick={backToWeeks} className="text-xs">
                  返回改周
                </Button>
              </div>
              <div className="grid grid-cols-7 gap-1">
                {WEEKDAY_LABELS.map((label, i) => (
                  <Button
                    key={label}
                    size="sm"
                    variant={isWeekdayActive(i) ? 'default' : 'outline'}
                    className="rounded-md px-1 text-xs"
                    onClick={() => toggleWeekday(i)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                已选 {selectedWeeks.length} 个周：{' '}
                {selectedWeeks
                  .map((ws) => `${ws.format('MM/DD')}-${ws.add(6, 'day').format('MM/DD')}`)
                  .join('、')}
              </p>
              {weekdayTemplate.size > 0 && (
                <p className="text-xs text-primary">
                  已选 {weekdayTemplate.size} 个周几，点击下方按钮确认生成的日期
                </p>
              )}
              <Button
                size="sm"
                className="w-full mt-1"
                onClick={goToConfirm}
                disabled={weekdayTemplate.size === 0}
              >
                下一步：确认日期
              </Button>
            </>
          ) : (
            <>
              {/* 阶段三：确认日期表 */}
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold">
                  ③ 确认预约日期（共 {dates.length} 天，点击 × 可移除）
                </p>
                <Button size="sm" variant="ghost" onClick={backToWeekdays} className="text-xs">
                  返回改周几
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                已选 {selectedWeeks.length} 个周 ·{' '}
                {WEEKDAY_LABELS.filter((_, i) => weekdayTemplate.has(i)).join('、')}
              </p>
              {dates.length > 0 ? (
                <div className="space-y-1 border rounded-md p-2 max-h-40 overflow-y-auto">
                  {dates
                    .slice()
                    .sort((a, b) => a.getTime() - b.getTime())
                    .map((d) => {
                      const key = dayjs(d).format('YYYY-MM-DD');
                      return (
                        <div
                          key={key}
                          className="flex items-center justify-between rounded px-2 py-1 bg-accent/40 text-xs"
                        >
                          <span>
                            {dayjs(d).format('MM/DD')}{' '}
                            {WEEKDAY_LABELS[dayjs(d).day() === 0 ? 6 : dayjs(d).day() - 1]}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeDate(key)}
                            className="text-muted-foreground hover:text-destructive text-sm leading-none"
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  暂无生成的日期，请返回重新选择周几
                </p>
              )}
              {/* 阶段三：日历手动补充 + 清空（仅可约范围内可选） */}
              <Calendar
                mode="multiple"
                selected={dates}
                onSelect={(d) => onDatesChange(d ?? [])}
                disabled={(date: Date) => !isDateBookable(dayjs(date).format('YYYY-MM-DD'))}
              />
              <div className="flex items-center justify-between">
                <Button size="sm" variant="ghost" onClick={clearDates} className="text-xs">
                  清空
                </Button>
                <Button
                  size="sm"
                  onClick={() => setDatePopoverOpen(false)}
                  disabled={dates.length === 0}
                >
                  确认预约（{dates.length} 天）
                </Button>
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

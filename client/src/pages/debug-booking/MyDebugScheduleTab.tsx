import { useMemo, useState, type FC } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { cn } from '@client/src/lib/utils';
import { DateField } from '@/components/date-field';
import { FieldChip } from '@/components/business-ui/field-chip';
import { AsyncPanelShell } from '@/components/states';
import { useMyDebugSchedule } from '@/api/booking-queries';
import { getBeijingDateStr, shiftDateStr } from '@shared/booking-window';
import {
  DEBUG_SLOTS,
  formatDebugSlotLabel,
  isDebugSlotStarted,
  type DebugScheduleSlot,
  type DebugSlotState,
} from '@shared/debug-booking';

/** 档位状态 → 文案（「已约」的正文由占用者取代，此处只作兜底） */
const SLOT_STATE_TEXT: Record<DebugSlotState, string> = {
  available: '空闲',
  booked: '已约',
  suspended: '已暂停',
  closed: '休息',
  past: '已过',
};

/**
 * 单档状态内容（右侧）。
 *
 * 已约档按「已约确认条」配方呈现：底色 + 左侧强调条由外层行给出，这里只管正文。
 * 已开始但尚未确认的档位补一个「待确认」微标——调试师据此知道还有一场没收尾。
 */
const SlotStateCell: FC<{ slot: DebugScheduleSlot; date: string }> = ({
  slot,
  date,
}) => {
  if (slot.state === 'booked') {
    if (!slot.occupant) {
      return (
        <span className="text-xs text-muted-foreground">
          {SLOT_STATE_TEXT.booked}
        </span>
      );
    }
    const pending =
      isDebugSlotStarted(date, slot.slotIndex) && !slot.occupant.verdict;
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
        <span className="text-sm font-semibold leading-tight text-tone-confirmed-950">
          {slot.occupant.streamerNickname}
        </span>
        {slot.occupant.isOnlineStreamer === true && (
          <FieldChip family="type-online">线上</FieldChip>
        )}
        <span className="text-xs text-tone-confirmed-900/80">
          运营 {slot.occupant.operatorName}
        </span>
        {pending && <FieldChip family="attention">待确认</FieldChip>}
      </div>
    );
  }

  if (slot.state === 'suspended') {
    return <FieldChip family="attention">已暂停</FieldChip>;
  }

  if (slot.state === 'closed') {
    return <FieldChip family="neutral">休息</FieldChip>;
  }

  return (
    <span className="text-xs text-muted-foreground">
      {SLOT_STATE_TEXT[slot.state]}
    </span>
  );
};

/** 单档一行：左侧档号 + 时段（共享文案），右侧状态 */
const ScheduleRow: FC<{ slot: DebugScheduleSlot; date: string }> = ({
  slot,
  date,
}) => {
  const booked = slot.state === 'booked';
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 px-4 py-2.5',
        booked && 'bg-tone-confirmed-50/75',
      )}
    >
      <span
        className={cn(
          'text-xs font-semibold whitespace-nowrap tabular-nums',
          booked ? 'text-tone-confirmed-950' : 'text-muted-foreground',
        )}
      >
        {formatDebugSlotLabel(slot.slotIndex)}
      </span>
      <SlotStateCell slot={slot} date={date} />
    </div>
  );
};

/**
 * 我的排班（调试师本人视角）。
 *
 * 只取 `/mine` 的一行——服务端按当前身份裁好，同事的预约不会出现在这里。
 * 九档的展示顺序固定取自 `DEBUG_SLOTS`，缺档由服务端返回的状态补齐（`closed` = 休息）。
 */
const MyDebugScheduleTab: FC = () => {
  const [date, setDate] = useState(() => getBeijingDateStr(new Date()));
  const schedule = useMyDebugSchedule(date);
  const technician = schedule.data?.technician ?? null;

  // 服务端按档位返回；用 Map 对齐固定九档顺序，避免错位
  const slots = useMemo(() => {
    const byIndex = new Map<number, DebugScheduleSlot>();
    for (const slot of technician?.slots ?? []) {
      byIndex.set(slot.slotIndex, slot);
    }
    return DEBUG_SLOTS.map((entry) => byIndex.get(entry.index)).filter(
      (slot): slot is DebugScheduleSlot => Boolean(slot),
    );
  }, [technician]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="前一天"
            onClick={() => setDate(shiftDateStr(date, -1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <DateField value={date} onChange={setDate} />
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="后一天"
            onClick={() => setDate(shiftDateStr(date, 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setDate(getBeijingDateStr(new Date()))}
          >
            今天
          </Button>
        </div>
        {technician && (
          <span className="text-sm font-semibold leading-tight">
            {technician.technicianName}
          </span>
        )}
      </div>

      <AsyncPanelShell
        isLoading={schedule.isLoading}
        isError={schedule.isError}
        onRetry={() => {
          void schedule.refetch();
        }}
        isEmpty={!technician || slots.length === 0}
        emptyTitle={
          technician ? '该日暂无排班' : '当前账号不是调试师或已停用'
        }
        emptyDescription={
          technician
            ? '周末默认休息，管理员加开后此处会显示可约档期。'
            : '调试资格由管理员在人员名册中开通；开通后这里显示你本人在当日的九档排班。'
        }
        loadingVariant="list"
        loadingRows={5}
      >
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <div className="divide-y divide-border">
            {slots.map((slot) => (
              <ScheduleRow
                key={slot.slotIndex}
                slot={slot}
                date={date}
              />
            ))}
          </div>
        </div>
      </AsyncPanelShell>
    </div>
  );
};

export default MyDebugScheduleTab;

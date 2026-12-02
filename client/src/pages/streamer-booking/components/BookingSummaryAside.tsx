import dayjs from 'dayjs';
import { AlertTriangle, ArrowRightLeft, Loader2, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FieldChip } from '@/components/business-ui/field-chip';
import type { BookingType } from '@shared/api.interface';
import type { RoomAvailabilityItem } from '@shared/room-availability';

const BOOKING_TYPE_LABELS: Record<BookingType, string> = {
  streamer: '主播直播',
  trial: '新人试播',
  debug: '灯光调试彩排',
};

interface BookingSummaryAsideProps {
  roomName: string;
  bookingType: BookingType;
  dates: Date[];
  intervals: { startHour: number; endHour: number }[];
  totalSelectedHours: number;
  nickname: string;
  hasConflict: boolean;
  alternativeRooms: RoomAvailabilityItem[];
  canSubmit: boolean;
  submitting: boolean;
  onSelectAlternativeRoom: (roomId: string) => void;
  onQuickSubmitLiveOnly: () => void;
}

/**
 * 桌面端右侧实时摘要凭条 + 冲突替代房推荐 + 快捷纯直播直交（OPT-06）。
 */
export function BookingSummaryAside({
  roomName,
  bookingType,
  dates,
  intervals,
  totalSelectedHours,
  nickname,
  hasConflict,
  alternativeRooms,
  canSubmit,
  submitting,
  onSelectAlternativeRoom,
  onQuickSubmitLiveOnly,
}: BookingSummaryAsideProps) {
  const intervalLabel =
    intervals.length > 0
      ? intervals
          .map(
            (iv) =>
              `${String(iv.startHour).padStart(2, '0')}:00–${String(iv.endHour).padStart(2, '0')}:00`,
          )
          .join('、')
      : '未选时段';

  return (
    <aside
      aria-label="预约实时摘要"
      className="lg:sticky lg:top-20 rounded-lg border border-border bg-card p-4 space-y-4"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <h3 className="text-sm font-bold text-foreground">实时核对凭条</h3>
        {totalSelectedHours > 0 ? (
          <FieldChip family={hasConflict ? 'attention' : 'ok'}>
            {hasConflict ? '含已约时段' : '空闲可约'}
          </FieldChip>
        ) : (
          <FieldChip family="neutral">待选时段</FieldChip>
        )}
      </div>

      <dl className="space-y-2 text-xs">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground shrink-0">房间</dt>
          <dd className="font-semibold text-foreground truncate">{roomName || '未选择'}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground shrink-0">类型</dt>
          <dd className="text-foreground">{BOOKING_TYPE_LABELS[bookingType]}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground shrink-0">日期</dt>
          <dd className="tabular-nums text-foreground">
            {dates.length === 0
              ? '未选择'
              : dates.length === 1
                ? dayjs(dates[0]).format('YYYY-MM-DD')
                : `${dates.length} 天（批量）`}
          </dd>
        </div>
        <div className="flex items-start justify-between gap-3">
          <dt className="text-muted-foreground shrink-0">时段</dt>
          <dd className="tabular-nums text-right text-foreground">
            {intervalLabel}
            {totalSelectedHours > 0 ? `（共 ${totalSelectedHours}h）` : ''}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground shrink-0">主播</dt>
          <dd className="font-medium text-foreground truncate">
            {nickname.trim() || '未填写'}
          </dd>
        </div>
      </dl>

      {hasConflict && (
        <div className="rounded-md border border-tone-attention-200 bg-tone-attention-50/80 p-3 space-y-2 text-xs text-tone-attention-950">
          <div className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle className="size-3.5 shrink-0 mt-0.5 text-tone-attention-700" />
            <span>
              当前时段含已约占用（支持高分置换，多日批量将自动跳过冲突日）
            </span>
          </div>
          {alternativeRooms.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-tone-attention-200/70">
              <div className="text-xs font-medium text-tone-attention-800">
                同日同时段完全空闲的替代直播间：
              </div>
              <div className="flex flex-col gap-1.5">
                {alternativeRooms.map((alt) => (
                  <Button
                    key={alt.roomId}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 justify-between bg-card text-xs font-medium"
                    onClick={() => onSelectAlternativeRoom(alt.roomId)}
                  >
                    <span className="truncate">
                      切换至 {alt.roomName}
                      {alt.floor ? ` · ${alt.floor}` : ''}
                    </span>
                    <ArrowRightLeft className="size-3 shrink-0 ml-1" />
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="space-y-2 pt-2 border-t border-border">
        <Button
          type="button"
          className="w-full"
          disabled={!canSubmit || submitting}
          onClick={onQuickSubmitLiveOnly}
        >
          {submitting ? (
            <Loader2 className="size-4 mr-1.5 animate-spin" />
          ) : (
            <Send className="size-4 mr-1.5" />
          )}
          {submitting ? '提交中…' : '直接提交直播预约（不约妆造）'}
        </Button>
        <p className="text-xs text-muted-foreground leading-relaxed">
          需同时预约妆造或使用运营视角预演，请点击左侧「下一步：妆造联动」。
        </p>
      </div>
    </aside>
  );
}

import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import { formatHour, formatSpecialBookingType } from '../format';
import { EmptyState } from '@/components/states';
import { FieldChip } from '@/components/business-ui/field-chip';
import { HintTooltip } from '@/components/hint-tooltip';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  relayCoverBucket,
  relayCoverUrl,
  resolveRelayHealth,
  resolveRelayStream,
  type RelayStatusResponse,
} from '@shared/live-wall-relay';
import { RELAY_BASE } from '@/lib/live-wall-relay';
import { RoomPlayer } from './RoomPlayer';
import { StreamerWeekPanel } from './StreamerWeekPanel';
import type { LiveWallRoom } from '@shared/live-wall';

interface DetailDrawerProps {
  room: LiveWallRoom | null;
  today: string;
  weekStart: string;
  relayStatus: RelayStatusResponse | null;
  positionLabel?: string;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}

export function DetailDrawer({
  room,
  today,
  weekStart,
  relayStatus,
  positionLabel,
  onPrev,
  onNext,
  onClose,
}: DetailDrawerProps) {
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!room) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (event.key === 'ArrowLeft' && onPrev) {
        event.preventDefault();
        onPrev();
      }
      if (event.key === 'ArrowRight' && onNext) {
        event.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [room, onPrev, onNext]);

  const streamAvailable = room
    ? resolveRelayStream(relayStatus ?? {}, room.booking?.streamerSphId ?? '')
    : false;
  const sourceMessage = relayStatus ? resolveRelayHealth(relayStatus).message : null;
  const specialType = room?.booking ? formatSpecialBookingType(room.booking.bookingType) : null;

  return (
    <Sheet
      open={Boolean(room)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        ref={contentRef}
        side="right"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          // 阻止自动聚焦首个带 HintTooltip 的「上一间」按钮：避免抽屉打开瞬间误弹 Tooltip
          // 并在 DismissableLayer 栈顶吞掉首次 Escape 键（保留 Tab 键盘聚焦弹出提示）
          event.preventDefault();
          contentRef.current?.focus();
        }}
        className="w-full sm:max-w-[460px] gap-0 bg-card p-0 shadow-lg focus:outline-none data-[state=open]:duration-200 data-[state=closed]:duration-150"
      >
        <SheetDescription className="sr-only">
          直播间当前状态、实时画面预览及本周排班详情
        </SheetDescription>
        {room && (
          <>
            <header className="flex items-start gap-3 border-b border-border px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <SheetTitle className="truncate text-[15px] font-semibold text-foreground">
                    {room.booking?.streamerNickname ?? '空闲房间'}
                  </SheetTitle>
                  <span className="rounded border border-border bg-background px-1.5 py-0.5 text-xs font-semibold text-foreground">
                    {room.roomName}
                  </span>
                  {specialType && (
                    <FieldChip family={specialType.family} className="px-1.5 py-0 text-xs">
                      {specialType.label}
                    </FieldChip>
                  )}
                </div>
                <p className="mt-0.5 truncate font-sans tabular-nums text-xs text-muted-foreground">
                  {room.booking ? (
                    <>
                      <span className="font-mono">{room.booking.streamerSphId}</span> · 运营{' '}
                      {room.booking.operatorName}
                    </>
                  ) : room.nextBooking ? (
                    `${room.nextBooking.date === today ? '今日' : '次日'} ${formatHour(room.nextBooking.startHour)} · ${room.nextBooking.streamerNickname}`
                  ) : (
                    '今晚无预约'
                  )}
                </p>
              </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {onPrev && onNext && (
              <div className="mr-1 flex items-center gap-0.5 rounded-md border border-border bg-background p-0.5">
                <HintTooltip content="上一间 (←)">
                  <button
                    type="button"
                    onClick={onPrev}
                    className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    aria-label="上一间"
                  >
                    <ChevronLeft className="size-3.5" />
                  </button>
                </HintTooltip>
                {positionLabel && (
                  <span className="px-1 text-xs tabular-nums text-muted-foreground">
                    {positionLabel}
                  </span>
                )}
                <HintTooltip content="下一间 (→)">
                  <button
                    type="button"
                    onClick={onNext}
                    className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    aria-label="下一间"
                  >
                    <ChevronRight className="size-3.5" />
                  </button>
                </HintTooltip>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              aria-label="关闭"
            >
              <X className="size-4" />
            </button>
          </div>
        </header>

        {room.booking && (
          <div className="border-b border-border">
            <RoomPlayer
              key={`${room.booking.streamerSphId}-${streamAvailable}`}
              sphId={room.booking.streamerSphId}
              coverSrc={
                streamAvailable
                  ? relayCoverUrl(
                      RELAY_BASE,
                      room.booking.streamerSphId,
                      relayCoverBucket(Date.now()),
                    )
                  : null
              }
              relayAvailable={streamAvailable}
              sourceMessage={sourceMessage}
            />
          </div>
        )}

        {room.booking ? (
          <StreamerWeekPanel sphId={room.booking.streamerSphId} weekStart={weekStart} />
        ) : (
          <div className="flex flex-1 flex-col gap-4 p-5">
            {room.nextBooking && (
              <div className="rounded-lg border border-border bg-background p-4">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <Clock className="size-3.5" />
                  下一场排班
                </p>
                <p className="mt-2 text-base font-semibold text-foreground">
                  {room.nextBooking.streamerNickname}
                </p>
                <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                  {room.nextBooking.date === today ? '今日' : room.nextBooking.date} ·{' '}
                  {formatHour(room.nextBooking.startHour)} 开播
                </p>
              </div>
            )}
            <div className="flex flex-1 items-center justify-center">
              <EmptyState
                title="这间此刻没有预约"
                description="选中一个正在播的房间，或用右上角箭头切到相邻房间查看本周数据"
              />
            </div>
          </div>
        )}

            <footer className="flex items-center justify-between gap-2 border-t border-border bg-background/60 px-4 py-2 text-xs text-muted-foreground">
              <span>画面来自本机中继（127.0.0.1），仅在采集机可见</span>
              {onPrev && onNext && (
                <span className="hidden sm:inline">←/→ 切间 · ESC 关闭</span>
              )}
            </footer>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

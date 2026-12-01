import { Clock, VideoOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatHour, formatMoney, formatSpecialBookingType } from '../format';
import type { LiveWallRoom } from '@shared/live-wall';
import { Image } from '@client/src/components/ui/image';
import { FieldChip } from '@/components/business-ui/field-chip';
import { useRelayCover } from '../hooks/useRelayCover';
import type { WallDensity } from './WallHeader';

interface RoomTileProps {
  room: LiveWallRoom;
  /** 服务端口径的「今天」，用于判定「下一场」是今天还是次日 */
  today: string;
  /** 本机中继的封面地址；null = 该房间此刻没有占用或无流，不请求图 */
  coverSrc: string | null;
  selected: boolean;
  density: WallDensity;
  onSelect: (room: LiveWallRoom) => void;
}

function nextLabel(room: LiveWallRoom, today: string): string | null {
  const next = room.nextBooking;
  if (!next) return null;
  const time = formatHour(next.startHour);
  if (next.date === today) return `下一场 ${time} · ${next.streamerNickname}`;
  return `次日 ${time} · ${next.streamerNickname}`;
}

export function RoomTile({
  room,
  today,
  coverSrc,
  selected,
  density,
  onSelect,
}: RoomTileProps): React.ReactElement {
  const readyCover = useRelayCover(coverSrc);
  const showCover = Boolean(readyCover);
  const occupied = room.bookingStatus !== null;
  const pending = room.bookingStatus === 'pending_approval';
  const nextText = room.nextBooking ? nextLabel(room, today) : null;
  const specialType = room.booking ? formatSpecialBookingType(room.booking.bookingType) : null;

  const progressPct =
    room.progress && room.progress.totalHours > 0
      ? Math.min(100, Math.round((room.progress.elapsedHours / room.progress.totalHours) * 100))
      : 0;

  const revenue = room.todayMetric?.revenue;
  const hasRevenue = revenue !== null && revenue !== undefined;

  return (
    <button
      type="button"
      onClick={() => onSelect(room)}
      aria-pressed={selected}
      className={cn(
        'group relative flex w-full flex-col self-start overflow-hidden rounded-lg border text-left transition-colors duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
        density === 'fit' ? 'aspect-[4/5]' : 'aspect-[3/4]',
        occupied
          ? cn(
              'bg-card shadow-xs hover:border-tone-neutral-300',
              pending ? 'border-tone-attention-300' : 'border-border',
            )
          : 'border-border/80 bg-tone-neutral-50/90 hover:border-tone-neutral-300 hover:bg-card',
        selected && 'border-primary ring-2 ring-primary/40 ring-offset-1',
      )}
    >
      {room.booking ? (
        <>
          {/* 上半区：画面帧 */}
          <div className="relative min-h-0 flex-1 overflow-hidden bg-tone-neutral-100/70">
            {showCover ? (
              <Image
                src={readyCover ?? undefined}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
            ) : (
              <div className="flex size-full flex-col items-center justify-center gap-1.5 bg-muted/35 px-3 text-center">
                <span className="select-none text-lg font-semibold text-foreground/20 sm:text-xl">
                  {room.roomName}
                </span>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                  <VideoOff className="size-3.5" aria-hidden="true" />
                  暂无实时画面
                </span>
              </div>
            )}

            {/* 顶部画内 HUD：房间铭牌 + 类型标签 + 状态微标 */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-1.5 p-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-xs font-semibold',
                    showCover
                      ? 'bg-foreground/80 text-background'
                      : 'border border-border bg-card/95 text-foreground shadow-2xs',
                  )}
                >
                  {room.roomName}
                </span>
                {specialType && (
                  <FieldChip
                    family={specialType.family}
                    className="px-1.5 py-0.5 text-xs leading-tight"
                  >
                    {specialType.label}
                  </FieldChip>
                )}
              </div>

              {pending ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded border border-tone-attention-300 bg-tone-attention-100 px-1.5 py-0.5 text-xs font-bold text-tone-attention-900">
                  <span className="size-1.5 rounded-full bg-tone-attention-600" aria-hidden="true" />
                  待审批
                </span>
              ) : (
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-bold',
                    showCover
                      ? 'bg-foreground/80 text-background'
                      : 'border border-tone-confirmed-200 bg-tone-confirmed-50 text-tone-confirmed-700',
                  )}
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      showCover ? 'bg-tone-ok-500' : 'bg-tone-confirmed-600',
                    )}
                    aria-hidden="true"
                  />
                  已在播
                </span>
              )}
            </div>
          </div>

          {/* 底部精工数据坞：顶部集成 3px 进度轨 + 清晰双行字阶 */}
          <div className="relative shrink-0 border-t border-border/80 bg-card">
            <div className="h-[3px] w-full bg-tone-neutral-200/80">
              <div
                className={cn(
                  'h-full transition-[width] duration-300',
                  pending ? 'bg-tone-attention-500' : 'bg-tone-confirmed-600',
                )}
                style={{ width: `${pending ? 0 : progressPct}%` }}
              />
            </div>

            <div className="px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-semibold leading-snug text-foreground sm:text-[15px]">
                  {room.booking.streamerNickname}
                </p>
                {room.booking.operatorName && (
                  <span className="shrink-0 truncate text-xs font-normal text-muted-foreground">
                    {room.booking.operatorName}
                  </span>
                )}
              </div>

              <div className="mt-1 flex items-baseline justify-between gap-2 tabular-nums">
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {formatHour(room.booking.startHour)}–{formatHour(room.booking.endHour)}
                  {room.progress
                    ? ` · ${room.progress.elapsedHours.toFixed(1)}/${room.progress.totalHours}h`
                    : ''}
                </span>
                <span
                  className={cn(
                    'shrink-0 text-sm font-semibold sm:text-[15px]',
                    hasRevenue ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {hasRevenue && (
                    <span className="mr-0.5 text-xs font-medium text-muted-foreground">¥</span>
                  )}
                  {formatMoney(revenue)}
                </span>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* 空闲态：沉静退居背景，突出下一场预告 */
        <div className="flex size-full flex-col justify-between p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-muted-foreground">
              {room.roomName}
            </span>
            <span className="rounded border border-border bg-card px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
              空闲
            </span>
          </div>

          <div className="flex flex-1 flex-col items-center justify-center px-2 text-center">
            <span className="select-none text-xl font-semibold text-foreground/[0.08] sm:text-2xl">
              {room.roomName}
            </span>
          </div>

          <div className="shrink-0">
            {nextText ? (
              <div className="flex items-center gap-1.5 rounded-md border border-border/80 bg-card px-2.5 py-1.5 text-xs font-medium text-foreground">
                <Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate">{nextText}</span>
              </div>
            ) : (
              <p className="px-0.5 text-xs text-muted-foreground">今晚无预约</p>
            )}
          </div>
        </div>
      )}
    </button>
  );
}

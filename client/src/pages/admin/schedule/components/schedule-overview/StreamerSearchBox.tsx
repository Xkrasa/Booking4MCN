import React, { useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { Search, Loader2, ChevronDown, UserRound } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { StreamerSearchItem } from '@shared/admin-schedule';
import { useStreamerWeekSearch } from './hooks/useStreamerWeekSearch';

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DEBOUNCE_MS = 300;
const MAX_STREAMERS = 20;

interface StreamerGroup {
  key: string;
  nickname: string;
  sphId: string;
  bookings: StreamerSearchItem[];
}

interface StreamerSearchBoxProps {
  weekStartKey: string;
  onLocate: (booking: StreamerSearchItem) => void;
}

function formatBookingLabel(booking: StreamerSearchItem): string {
  const date = dayjs(booking.bookingDate);
  const weekday = WEEKDAY_LABELS[date.day()] ?? '';
  const hours = `${String(booking.startHour).padStart(2, '0')}:00-${String(booking.endHour).padStart(2, '0')}:00`;
  const duration = booking.endHour <= booking.startHour
    ? booking.endHour + 24 - booking.startHour
    : booking.endHour - booking.startHour;
  return `${weekday} ${date.format('M/D')} · ${booking.roomName} · ${hours} (${duration}h)`;
}

export const StreamerSearchBox: React.FC<StreamerSearchBoxProps> = ({
  weekStartKey,
  onLocate,
}) => {
  const [keyword, setKeyword] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(keyword);
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const { data, isFetching, isError } = useStreamerWeekSearch(weekStartKey, debounced);
  const bookings: StreamerSearchItem[] = data ?? [];

  const groups = useMemo<StreamerGroup[]>(() => {
    const map = new Map<string, StreamerGroup>();
    for (const booking of bookings) {
      const key = `${booking.streamerSphId}|${booking.streamerNickname}`;
      const existing = map.get(key);
      if (existing) {
        existing.bookings.push(booking);
      } else {
        map.set(key, {
          key,
          nickname: booking.streamerNickname,
          sphId: booking.streamerSphId,
          bookings: [booking],
        });
      }
    }
    return [...map.values()]
      .sort((a: StreamerGroup, b: StreamerGroup) => b.bookings.length - a.bookings.length)
      .slice(0, MAX_STREAMERS);
  }, [bookings]);

  const showDropdown = open && keyword.trim().length > 0;

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
        <Input
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls="streamer-search-listbox"
          aria-autocomplete="list"
          value={keyword}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            setKeyword(e.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            if (keyword.trim()) setOpen(true);
          }}
          onClick={() => {
            if (keyword.trim()) setOpen(true);
          }}
          placeholder="搜主播昵称 / SphID"
          className="h-8 w-44 pl-8 text-xs"
        />
      </div>

      {showDropdown && (
        <div
          id="streamer-search-listbox"
          className="absolute left-0 top-full z-50 mt-1 w-[320px] rounded-md border bg-card p-1 shadow-lg max-h-80 overflow-y-auto overscroll-contain"
        >
          {isError ? (
            <div className="flex items-center justify-center px-2 py-4 text-xs text-muted-foreground">
              搜索出错，请稍后重试
            </div>
          ) : isFetching && groups.length === 0 ? (
            <div className="flex items-center justify-center gap-1.5 px-2 py-4 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              搜索中...
            </div>
          ) : groups.length === 0 ? (
            <div className="flex items-center justify-center px-2 py-4 text-xs text-muted-foreground">
              未找到匹配主播（本周直播预约）
            </div>
          ) : (
            groups.map((group: StreamerGroup) => {
              const expanded = expandedKey === group.key;
              return (
                <div key={group.key}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedKey(expanded ? null : group.key)}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-bold text-[13px] leading-tight tracking-tight text-foreground">
                      {group.nickname}
                    </span>
                    <span className="shrink-0 truncate max-w-[90px] text-xs text-muted-foreground">
                      {group.sphId}
                    </span>
                    <span className="shrink-0 text-xs font-medium text-muted-foreground">
                      {group.bookings.length}场
                    </span>
                    <ChevronDown
                      className={cn(
                        'size-3.5 shrink-0 text-muted-foreground transition-transform',
                        expanded && 'rotate-180',
                      )}
                    />
                  </button>
                  {expanded && (
                    <div className="pb-1 pl-7">
                      {group.bookings.map((booking: StreamerSearchItem) => (
                        <button
                          key={booking.bookingId}
                          type="button"
                          onClick={() => {
                            onLocate(booking);
                            setOpen(false);
                          }}
                          className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {formatBookingLabel(booking)}
                          </span>
                          {booking.status === 'pending_approval' && (
                            <span className="shrink-0 rounded border border-tone-attention-200 bg-tone-attention-100/90 px-1.5 py-0.5 text-xs font-semibold text-tone-attention-800">
                              待审
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

export default StreamerSearchBox;

import { StatusDot } from '@/components/status-dot';
import { EmptyState } from '@/components/states';
import { cn } from '@/lib/utils';

export interface ScheduleCardSession {
  key: string;
  roomName: string;
  timeLabel: string;
  durationHours: number;
  status: string | null;
}

export interface ScheduleCardDayGroup {
  date: string;
  weekday: string;
  sessions: ScheduleCardSession[];
}

export interface ScheduleCardItem {
  streamerNickname: string;
  operatorNames: string[];
  groupLeaders: string[];
  totalBookings: number;
  totalHours: number;
  totalDuration: number;
  totalRevenue: number;
  days: ScheduleCardDayGroup[];
}

interface ScheduleCardsProps {
  agendas: ScheduleCardItem[];
  type?: 'streamer' | 'makeup';
}

/** 主播关联日程卡片视图（按主播 → 日期聚合，同天连续时段合并展示） */
export function ScheduleCards({ agendas, type = 'streamer' }: ScheduleCardsProps) {
  if (agendas.length === 0) {
    return (
      <EmptyState
        compact
        title="本周暂无主播预约排班记录"
      />
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {agendas.map((item) => (
        <div
          key={item.streamerNickname}
          className="rounded-lg border border-border bg-card p-4 shadow-2xs hover:shadow-xs transition-shadow flex flex-col justify-between gap-3"
        >
          <div>
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border/60">
              <div className="flex items-center gap-2 min-w-0">
                <div className="size-8 shrink-0 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold text-xs border border-primary/20">
                  {item.streamerNickname.slice(0, 1)}
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm text-foreground truncate">
                    {item.streamerNickname}
                  </div>
                  {(item.operatorNames.length > 0 || item.groupLeaders.length > 0) && (
                    <div className="text-xs text-muted-foreground truncate">
                      {item.operatorNames.length > 0 && (
                        <span>运营：{item.operatorNames.join('、')}</span>
                      )}
                      {item.operatorNames.length > 0 && item.groupLeaders.length > 0 && (
                        <span className="mx-1">·</span>
                      )}
                      {item.groupLeaders.length > 0 && (
                        <span>组长：{item.groupLeaders.join('、')}</span>
                      )}
                    </div>
                  )}
                  <div className="text-xs tabular-nums text-muted-foreground">
                    {type === 'streamer'
                      ? `本周预约 ${item.totalBookings} 场 · ${item.totalHours}h`
                      : `本周预约 ${item.totalBookings} 档`}
                  </div>
                </div>
              </div>
              {item.totalRevenue > 0 && (
                <div className="text-right shrink-0">
                  <span className="text-sm font-semibold tabular-nums text-tone-metric-revenue">
                    ¥{item.totalRevenue.toLocaleString()}
                  </span>
                  <div className="text-xs text-muted-foreground">累计流水</div>
                </div>
              )}
            </div>

            <div className="mt-3 space-y-2 max-h-72 overflow-y-auto pr-1">
              {item.days.map((day) => (
                <div
                  key={day.date}
                  className="rounded-md bg-muted/40 border border-border/50 px-2.5 py-2 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold tabular-nums text-foreground">
                      {day.date.slice(5)}（{day.weekday}）
                    </span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {day.sessions.length > 1 ? `${day.sessions.length} 场` : ''}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {day.sessions.map((session) => {
                      const isPending = session.status === 'pending_approval';
                      return (
                        <div
                          key={session.key}
                          className={cn(
                            'flex items-center justify-between gap-2 rounded border px-2 py-1',
                            isPending
                              ? 'border-tone-attention-200 bg-tone-attention-50/75 text-tone-attention-950'
                              : 'border-border/60 bg-background text-foreground',
                          )}
                        >
                          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                            <span className="font-semibold tabular-nums text-foreground">
                              {session.timeLabel}
                            </span>
                            {type === 'streamer' && (
                              <span className="text-xs tabular-nums text-muted-foreground">
                                {session.durationHours}h
                              </span>
                            )}
                            <span className="text-xs px-1.5 py-0.5 rounded bg-muted/60 border border-border/60 text-muted-foreground truncate">
                              {session.roomName}
                            </span>
                          </div>
                          <StatusDot status={isPending ? 'pending_approval' : 'confirmed'} />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import dayjs, { Dayjs } from 'dayjs';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/date-field';
import { AsyncPanelShell } from '@/components/states';
import { SegmentedControl } from '@/components/segmented-control';
import { HintTooltip } from '@/components/hint-tooltip';
import { cn } from '@/lib/utils';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { useDaySchedule } from '@/api/admin-panel-queries';
import {
  useAdminDebugSlotBoard,
  useBatchToggleDebugSlots,
  useBatchToggleRoomMaintenance,
  useMaintenanceBlocks,
  useRoomMaintenanceList,
} from '@/api/booking-queries';
import {
  MAKEUP_SLOTS,
  MAKEUP_SLOT_MINUTES,
  getMakeupSlotTimeRange,
} from '@shared/makeup-booking';
import {
  DEBUG_SLOTS,
  getDebugSlotTimeRange,
  type AdminDebugSlotState,
} from '@shared/debug-booking';
import {
  MAKEUP_ARTIST_SLOT_TARGETS,
  resolveMakeupArtistSlotId,
  type MaintenanceRoomType,
} from '@shared/room-maintenance';
import { SCHEDULE_WEEKDAYS } from '@shared/schedule-board';
import { buildClosedSlotMap } from './closed-slot-map';
import SlotMatrixGrid, {
  type SlotMatrixCell,
  type SlotMatrixColumn,
  type SlotMatrixRow,
} from './SlotMatrixGrid';
import { SlotControlRulesDrawer } from './SlotControlRulesDrawer';

type SlotTab = 'live' | 'makeup' | 'debug';

const HOURS = Array.from({ length: 24 }, (_, i) => i);

const LIVE_COLUMNS: SlotMatrixColumn[] = HOURS.map((h) => ({
  id: String(h),
  label: String(h).padStart(2, '0'),
  title: `${String(h).padStart(2, '0')}:00-${String(h + 1).padStart(2, '0')}:00`,
}));

const MAKEUP_COLUMNS: SlotMatrixColumn[] = MAKEUP_SLOTS.map((s) => ({
  id: String(s.index),
  subLabel: `第${s.index}档`,
  label: getMakeupSlotTimeRange(s.index),
  title: s.name,
}));

const DEBUG_COLUMNS: SlotMatrixColumn[] = DEBUG_SLOTS.map((s) => ({
  id: String(s.index),
  subLabel: `第${s.index}档`,
  label: getDebugSlotTimeRange(s.index),
  title: s.name,
}));

const TAB_OPTIONS: Array<{ value: SlotTab; label: string; hint: string }> = [
  {
    value: 'live',
    label: '直播间时段',
    hint: '单点 1 格切换单小时，按住拖动可框选多个小时/多间直播间直接关闭或开放；点击行名或小时表头可整行/整列操作',
  },
  {
    value: 'makeup',
    label: '妆造档位',
    hint: '单点或按住拖动可批量暂停/开放化妆间与妆造工位档期（已有预约的档位自动锁定防误触）',
  },
  {
    value: 'debug',
    label: '调试师档期',
    hint: '工作日默认开放、周末默认休息；单点或按住拖动可批量暂停、恢复或周末加开档期',
  },
];

function buildMakeupMatrixRows(
  targets: Array<{ id: string; name: string; type: 'makeup' | 'artist' }>,
  type: 'makeup' | 'artist',
  closedMap: Map<string, Set<number>>,
  bookedMap: Map<string, Map<number, string>>,
): SlotMatrixRow[] {
  return targets
    .filter((t) => t.type === type)
    .map((target) => {
      const key = `${target.type}:${target.id}`;
      const rowClosed = closedMap.get(key);
      const rowBooked = bookedMap.get(key);
      const cells: Record<string, SlotMatrixCell> = {};
      for (const slot of MAKEUP_SLOTS) {
        const bookedLabel = rowBooked?.get(slot.index);
        const closed = rowClosed?.has(slot.index) ?? false;
        if (bookedLabel) {
          cells[String(slot.index)] = {
            state: 'booked',
            label: bookedLabel,
            tooltip: `${target.name} ${slot.name} · 已预约（${bookedLabel}）`,
          };
        } else if (closed) {
          cells[String(slot.index)] = {
            state: type === 'artist' ? 'suspended' : 'closed',
            label: type === 'artist' ? '调休' : '暂停',
            tooltip: `${target.name} ${slot.name} · 已暂停（单点或拖动恢复开放）`,
          };
        } else {
          cells[String(slot.index)] = {
            state: 'open',
            tooltip: `${target.name} ${slot.name} · 开放可约（单点或拖动暂停）`,
          };
        }
      }
      return {
        id: target.id,
        name: target.name,
        badge: type === 'artist' ? '工位' : undefined,
        cells,
      };
    });
}

const SlotStatusPanel: React.FC = () => {
  const [tab, setTab] = useState<SlotTab>('live');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [weekStart, setWeekStart] = useState<Dayjs>(() => {
    const now = dayjs();
    const day = now.day();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    return now.add(diffToMonday, 'day').startOf('day');
  });
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    dayjs().format('YYYY-MM-DD'),
  );

  const weekDays: Dayjs[] = useMemo(
    () => Array.from({ length: 7 }, (_, i) => weekStart.add(i, 'day')),
    [weekStart],
  );

  const scheduleQuery = useDaySchedule(
    selectedDate,
    tab === 'live' ? 'streamer' : 'makeup',
  );
  const blocksQuery = useMaintenanceBlocks(selectedDate);
  const debugBoardQuery = useAdminDebugSlotBoard(tab === 'debug' ? selectedDate : '');
  const maintenanceList = useRoomMaintenanceList();

  const batchMaintMutation = useBatchToggleRoomMaintenance();
  const batchDebugMutation = useBatchToggleDebugSlots();

  const rooms = useMemo(() => scheduleQuery.data?.rooms ?? [], [scheduleQuery.data]);
  const liveRooms = tab === 'live' ? rooms : [];
  const makeupRooms = tab === 'makeup' ? rooms : [];
  const debugTechnicians = useMemo(
    () => (tab === 'debug' ? (debugBoardQuery.data?.technicians ?? []) : []),
    [tab, debugBoardQuery.data],
  );

  const activeRuleCount = useMemo(
    () => (maintenanceList.data ?? []).filter((m) => m.status === 'active').length,
    [maintenanceList.data],
  );

  const maintenanceBlocks = useMemo(
    () =>
      (blocksQuery.data ?? []).filter((b) =>
        tab === 'live'
          ? b.roomType === 'live'
          : b.roomType === 'makeup' || b.roomType === 'artist',
      ),
    [blocksQuery.data, tab],
  );

  const liveClosed = useMemo(
    () =>
      buildClosedSlotMap(
        liveRooms.map((room) => ({ key: room.id, roomType: 'live', roomId: room.id })),
        HOURS.map((h) => ({ value: h, start: h * 60, end: (h + 1) * 60 })),
        maintenanceBlocks,
      ),
    [liveRooms, maintenanceBlocks],
  );

  const makeupTargets = useMemo(
    () => [
      ...makeupRooms.map((r) => ({ id: r.id, name: r.name, type: 'makeup' as const })),
      ...MAKEUP_ARTIST_SLOT_TARGETS.map((a) => ({
        id: a.id,
        name: a.name,
        type: 'artist' as const,
      })),
    ],
    [makeupRooms],
  );

  const makeupClosedMap = useMemo(
    () =>
      tab === 'makeup'
        ? buildClosedSlotMap(
            makeupTargets.map((t) => ({
              key: `${t.type}:${t.id}`,
              roomType: t.type,
              roomId: t.id,
            })),
            MAKEUP_SLOTS.map((slot) => ({
              value: slot.index,
              start: MAKEUP_SLOT_MINUTES[slot.index].start,
              end: MAKEUP_SLOT_MINUTES[slot.index].end,
            })),
            maintenanceBlocks,
          )
        : new Map<string, Set<number>>(),
    [tab, makeupTargets, maintenanceBlocks],
  );

  // 从同日排班派生已有预约格，防止管理员直接覆盖已约时段
  const liveBookedMap = useMemo(() => {
    const map = new Map<string, Map<number, string>>();
    if (tab !== 'live') return map;
    const slots = scheduleQuery.data?.timeSlots ?? [];
    slots.forEach((slot, hour) => {
      for (const cell of slot.bookings ?? []) {
        if (!cell?.bookingId) continue;
        let roomMap = map.get(cell.roomId);
        if (!roomMap) {
          roomMap = new Map<number, string>();
          map.set(cell.roomId, roomMap);
        }
        roomMap.set(hour, cell.streamerNickname || '已预约');
      }
    });
    return map;
  }, [tab, scheduleQuery.data]);

  const makeupBookedMap = useMemo(() => {
    const map = new Map<string, Map<number, string>>();
    if (tab !== 'makeup') return map;
    const slots = scheduleQuery.data?.timeSlots ?? [];
    slots.forEach((slot, idx) => {
      const slotIndex = idx + 1;
      for (const cell of slot.bookings ?? []) {
        if (!cell?.bookingId) continue;
        const label = cell.associatedStreamer || cell.streamerNickname || '已约';
        const roomKey = `makeup:${cell.roomId}`;
        let roomMap = map.get(roomKey);
        if (!roomMap) {
          roomMap = new Map<number, string>();
          map.set(roomKey, roomMap);
        }
        roomMap.set(slotIndex, label);

        if (cell.streamerNickname) {
          const artistId = resolveMakeupArtistSlotId(cell.streamerNickname);
          if (artistId) {
            const artistKey = `artist:${artistId}`;
            let artistMap = map.get(artistKey);
            if (!artistMap) {
              artistMap = new Map<number, string>();
              map.set(artistKey, artistMap);
            }
            artistMap.set(slotIndex, label);
          }
        }
      }
    });
    return map;
  }, [tab, scheduleQuery.data]);

  const liveRows = useMemo<SlotMatrixRow[]>(
    () =>
      liveRooms.map((room) => {
        const roomClosed = liveClosed.get(room.id);
        const roomBooked = liveBookedMap.get(room.id);
        const cells: Record<string, SlotMatrixCell> = {};
        for (const h of HOURS) {
          const hourLabel = `${String(h).padStart(2, '0')}:00-${String(h + 1).padStart(2, '0')}:00`;
          const bookedStreamer = roomBooked?.get(h);
          if (bookedStreamer) {
            cells[String(h)] = {
              state: 'booked',
              label: bookedStreamer,
              tooltip: `${room.name} ${hourLabel} · 已预约（${bookedStreamer}）`,
            };
          } else if (roomClosed?.has(h)) {
            cells[String(h)] = {
              state: 'closed',
              tooltip: `${room.name} ${hourLabel} · 已关闭（单点或拖动恢复开放）`,
            };
          } else {
            cells[String(h)] = {
              state: 'open',
              tooltip: `${room.name} ${hourLabel} · 开放可约（单点或拖动关闭）`,
            };
          }
        }
        return { id: room.id, name: room.name, cells };
      }),
    [liveRooms, liveClosed, liveBookedMap],
  );

  const makeupRoomRows = useMemo(
    () =>
      tab === 'makeup'
        ? buildMakeupMatrixRows(makeupTargets, 'makeup', makeupClosedMap, makeupBookedMap)
        : [],
    [tab, makeupTargets, makeupClosedMap, makeupBookedMap],
  );
  const makeupArtistRows = useMemo(
    () =>
      tab === 'makeup'
        ? buildMakeupMatrixRows(makeupTargets, 'artist', makeupClosedMap, makeupBookedMap)
        : [],
    [tab, makeupTargets, makeupClosedMap, makeupBookedMap],
  );

  const debugRows = useMemo<SlotMatrixRow[]>(
    () =>
      debugTechnicians.map((tech) => {
        const stateByIdx = new Map(tech.slots.map((c) => [c.slotIndex, c.state]));
        const cells: Record<string, SlotMatrixCell> = {};
        for (const slot of DEBUG_SLOTS) {
          const st: AdminDebugSlotState = stateByIdx.get(slot.index) ?? 'open';
          if (st === 'booked') {
            cells[String(slot.index)] = {
              state: 'booked',
              label: '已预约',
              tooltip: `${tech.technicianName} ${slot.name} · 已预约（请在档期板处理）`,
            };
          } else if (st === 'suspended') {
            cells[String(slot.index)] = {
              state: 'suspended',
              label: '暂停',
              tooltip: `${tech.technicianName} ${slot.name} · 已暂停调休（单点或拖动恢复开放）`,
            };
          } else if (st === 'closed') {
            cells[String(slot.index)] = {
              state: 'rest',
              label: '休息',
              tooltip: `${tech.technicianName} ${slot.name} · 周末休息（单点或拖动加开）`,
            };
          } else {
            cells[String(slot.index)] = {
              state: 'open',
              tooltip: `${tech.technicianName} ${slot.name} · 开放可约（单点或拖动暂停/关闭）`,
            };
          }
        }
        return {
          id: tech.technicianId,
          name: tech.technicianName,
          badge: '调试师',
          cells,
        };
      }),
    [debugTechnicians],
  );

  const handleWeekShift = (deltaWeeks: number) => {
    const newStart = weekStart.add(deltaWeeks, 'week');
    setWeekStart(newStart);
    const currentDayOfWeek = dayjs(selectedDate).day();
    const diff = currentDayOfWeek === 0 ? 6 : currentDayOfWeek - 1;
    setSelectedDate(newStart.add(diff, 'day').format('YYYY-MM-DD'));
  };

  const handleDatePick = (date: Date | undefined) => {
    if (!date) return;
    const picked = dayjs(date);
    const day = picked.day();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    setWeekStart(picked.add(diffToMonday, 'day').startOf('day'));
    setSelectedDate(picked.format('YYYY-MM-DD'));
  };

  const runBatchMaintenance = async (
    roomType: 'live' | 'makeup' | 'artist',
    action: 'close' | 'open',
    items: Array<{ roomId: string; startMinute: number; endMinute: number }>,
  ) => {
    if (items.length === 0) return;
    try {
      const res = await batchMaintMutation.mutateAsync({
        roomType,
        date: selectedDate,
        action,
        items,
      });
      notifyActionSuccess(res.message, '维保状态已更新', {
        id: `slot-maint-${roomType}`,
      });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '操作失败'));
    }
  };

  const runBatchDebug = async (
    action: 'close' | 'open',
    items: Array<{ technicianId: string; slotIndex: number }>,
  ) => {
    if (items.length === 0) return;
    try {
      const res = await batchDebugMutation.mutateAsync({
        date: selectedDate,
        action,
        items,
      });
      notifyActionSuccess(res.message, '调试档期状态已更新', {
        id: 'slot-debug-toggle',
      });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '调整失败'));
    }
  };

  const loading =
    scheduleQuery.isLoading ||
    blocksQuery.isLoading ||
    (tab === 'debug' && debugBoardQuery.isLoading);
  const hasError =
    scheduleQuery.isError ||
    blocksQuery.isError ||
    (tab === 'debug' && debugBoardQuery.isError);
  const busy = batchMaintMutation.isPending || batchDebugMutation.isPending;

  const activeTabMeta = TAB_OPTIONS.find((item) => item.value === tab)!;

  return (
    <>
      <Card className="rounded-lg border border-border bg-card shadow-xs overflow-hidden">
        <div className="flex flex-col gap-3 p-4 sm:p-5 bg-muted/10 border-b border-border/60">
          {/* 第 1 行：域切换 + 跨日规则台账入口 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<typeof tab>
              ariaLabel="时段管控对象切换"
              value={tab}
              onChange={setTab}
              options={TAB_OPTIONS}
              buttonClassName="px-3"
            />

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => setDrawerOpen(true)}
            >
              <SlidersHorizontal className="size-3.5" />
              跨日规则与台账（{activeRuleCount}）
            </Button>
          </div>

          {/* 第 2 行：周导航与日期选择 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
                <HintTooltip content="上一周">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleWeekShift(-1)}
                    className="h-7 w-7 p-0 rounded"
                    aria-label="上一周"
                  >
                    <ChevronLeft className="size-3.5" />
                  </Button>
                </HintTooltip>
                <HintTooltip content="返回本周今日">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleDatePick(new Date())}
                    className="h-7 px-2 text-xs font-sans font-medium rounded tabular-nums"
                  >
                    {`${weekDays[0].format('YYYY/MM/DD')} - ${weekDays[6].format('YYYY/MM/DD')}`}
                  </Button>
                </HintTooltip>
                <HintTooltip content="下一周">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleWeekShift(1)}
                    className="h-7 w-7 p-0 rounded"
                    aria-label="下一周"
                  >
                    <ChevronRight className="size-3.5" />
                  </Button>
                </HintTooltip>
              </div>

              <DateField
                value={selectedDate}
                onChange={(next) => {
                  if (next) handleDatePick(dayjs(next).toDate());
                }}
                placeholder="选择日期"
                className="h-8 w-36 text-xs font-sans tabular-nums"
              />
            </div>
          </div>

          <p className="text-xs text-muted-foreground">{activeTabMeta.hint}</p>
        </div>

        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {weekDays.map((d, index) => {
              const dStr = d.format('YYYY-MM-DD');
              const isSelected = dStr === selectedDate;
              const isToday = dStr === dayjs().format('YYYY-MM-DD');
              return (
                <button
                  key={dStr}
                  type="button"
                  onClick={() => setSelectedDate(dStr)}
                  className={cn(
                    'px-3 py-1.5 rounded-md text-xs transition-colors duration-150 flex items-center gap-1.5 border',
                    isSelected
                      ? 'bg-tone-current-500 text-primary-foreground border-tone-current-600 font-bold shadow-xs'
                      : 'bg-card text-foreground border-border hover:bg-muted/70 font-medium',
                  )}
                >
                  <span>{SCHEDULE_WEEKDAYS[index]}</span>
                  <span
                    className={cn(
                      'font-sans tabular-nums',
                      isSelected ? 'text-primary-foreground/90' : 'text-muted-foreground',
                    )}
                  >
                    {d.format('MM/DD')}
                  </span>
                  {isToday && (
                    <span
                      className={cn(
                        'size-1.5 rounded-full',
                        isSelected ? 'bg-primary-foreground' : 'bg-tone-current-500',
                      )}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <AsyncPanelShell
            isLoading={loading}
            isError={hasError}
            onRetry={() => {
              void scheduleQuery.refetch();
              void blocksQuery.refetch();
              if (tab === 'debug') void debugBoardQuery.refetch();
            }}
            isEmpty={
              tab === 'live'
                ? liveRows.length === 0
                : tab === 'debug'
                  ? debugRows.length === 0
                  : makeupRoomRows.length === 0 && makeupArtistRows.length === 0
            }
            loadingVariant="grid"
            loadingRows={4}
            loadingColumns={7}
            emptyTitle={
              tab === 'live'
                ? '暂无直播间数据'
                : tab === 'debug'
                  ? '暂无在职调试师（请先到「人员与角色」为成员开启调试师角色）'
                  : '暂无化妆间与工位数据'
            }
          >
            {tab === 'live' ? (
              <SlotMatrixGrid
                rowTitle="直播间"
                columns={LIVE_COLUMNS}
                rows={liveRows}
                compactCells
                busy={busy}
                minWidthClass="min-w-[820px]"
                onApplyCells={(items, action) => {
                  void runBatchMaintenance(
                    'live',
                    action,
                    items.map(({ rowId, colId }) => {
                      const h = Number(colId);
                      return {
                        roomId: rowId,
                        startMinute: h * 60,
                        endMinute: (h + 1) * 60,
                      };
                    }),
                  );
                }}
              />
            ) : tab === 'debug' ? (
              <SlotMatrixGrid
                rowTitle="调试师"
                columns={DEBUG_COLUMNS}
                rows={debugRows}
                busy={busy}
                minWidthClass="min-w-[780px]"
                onApplyCells={(items, action) => {
                  void runBatchDebug(
                    action,
                    items.map(({ rowId, colId }) => ({
                      technicianId: rowId,
                      slotIndex: Number(colId),
                    })),
                  );
                }}
              />
            ) : (
              <div className="space-y-4">
                <SlotMatrixGrid
                  rowTitle="化妆间档位"
                  columns={MAKEUP_COLUMNS}
                  rows={makeupRoomRows}
                  busy={busy}
                  minWidthClass="min-w-[680px]"
                  onApplyCells={(items, action) => {
                    void runBatchMaintenance(
                      'makeup',
                      action,
                      items
                        .map(({ rowId, colId }) => {
                          const range = MAKEUP_SLOT_MINUTES[Number(colId)];
                          return range
                            ? {
                                roomId: rowId,
                                startMinute: range.start,
                                endMinute: range.end,
                              }
                            : null;
                        })
                        .filter(
                          (x): x is { roomId: string; startMinute: number; endMinute: number } =>
                            x !== null,
                        ),
                    );
                  }}
                />
                <SlotMatrixGrid
                  rowTitle="妆造工位 / 调休"
                  columns={MAKEUP_COLUMNS}
                  rows={makeupArtistRows}
                  busy={busy}
                  minWidthClass="min-w-[680px]"
                  onApplyCells={(items, action) => {
                    void runBatchMaintenance(
                      'artist',
                      action,
                      items
                        .map(({ rowId, colId }) => {
                          const range = MAKEUP_SLOT_MINUTES[Number(colId)];
                          return range
                            ? {
                                roomId: rowId,
                                startMinute: range.start,
                                endMinute: range.end,
                              }
                            : null;
                        })
                        .filter(
                          (x): x is { roomId: string; startMinute: number; endMinute: number } =>
                            x !== null,
                        ),
                    );
                  }}
                />
              </div>
            )}

            {/* 三域统一图例 */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded border border-border bg-card" />
                开放可约
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded border border-tone-breach-200 slot-closed-stripes" />
                已关闭
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded border border-tone-attention-200 slot-paused-stripes" />
                已暂停 / 调休
              </span>
              {tab === 'debug' && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-3.5 rounded border border-border bg-muted/45" />
                  休息（周末默认）
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3.5 rounded border border-tone-confirmed-200 bg-tone-confirmed-50/90" />
                已有预约（锁定不可关）
              </span>
            </div>
          </AsyncPanelShell>
        </div>
      </Card>

      <SlotControlRulesDrawer
        key={`${tab}:${selectedDate}:${drawerOpen ? 'open' : 'closed'}`}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        defaultRoomType={tab as MaintenanceRoomType}
        defaultDate={selectedDate}
      />
    </>
  );
};

export default SlotStatusPanel;

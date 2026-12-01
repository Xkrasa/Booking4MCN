import React, { useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { DateField } from '@/components/date-field';
import { AsyncPanelShell } from '@/components/states';
import { cn } from '@/lib/utils';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import {
  useAdminDebugSlotBoard,
  useCreateRoomMaintenance,
  useDeleteRoomMaintenance,
  useFinishRoomMaintenance,
  useLiveRooms,
  useMakeupRooms,
  useRoomMaintenanceList,
} from '@/api/booking-queries';
import { getBeijingDateStr } from '@shared/booking-window';
import { DEBUG_SLOT_MINUTES, DEBUG_SLOTS } from '@shared/debug-booking';
import {
  MAKEUP_SLOTS,
  MAKEUP_SLOT_MINUTES,
  formatMinutesToHHmm,
} from '@shared/makeup-booking';
import {
  MAINTENANCE_TYPE_LABELS,
  MAKEUP_ARTIST_SLOT_TARGETS,
  formatMaintenanceRange,
  type MaintenanceRoomType,
  type MaintenanceType,
} from '@shared/room-maintenance';

const ROOM_TYPE_LABELS: Record<MaintenanceRoomType, string> = {
  live: '直播间',
  makeup: '化妆间',
  artist: '化妆师',
  debug: '调试师',
};

const RESOURCE_TYPES: MaintenanceType[] = [
  'repair',
  'cleaning',
  'acoustic',
  'reserved',
  'closed',
];
const PERSON_TYPES: MaintenanceType[] = ['leave', 'reserved', 'closed'];
const HOUR_MINUTES = Array.from({ length: 25 }, (_, i) => i * 60);

interface SlotControlRulesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultRoomType: MaintenanceRoomType;
  defaultDate: string;
}

export const SlotControlRulesDrawer: React.FC<SlotControlRulesDrawerProps> = ({
  open,
  onOpenChange,
  defaultRoomType,
  defaultDate,
}) => {
  const [drawerTab, setDrawerTab] = useState<'create' | 'list'>('create');
  const [statusFilter, setStatusFilter] = useState<'active' | 'finished' | 'all'>('active');
  const [onlyMultiDayOrManual, setOnlyMultiDayOrManual] = useState(false);

  const [roomType, setRoomType] = useState<MaintenanceRoomType>(defaultRoomType);
  const [targetId, setTargetId] = useState('');
  const [startDate, setStartDate] = useState(defaultDate || getBeijingDateStr());
  const [endDate, setEndDate] = useState(defaultDate || getBeijingDateStr());
  const [wholeDay, setWholeDay] = useState(true);
  const [startMinute, setStartMinute] = useState(0);
  const [endMinute, setEndMinute] = useState(1440);
  const [maintenanceType, setMaintenanceType] = useState<MaintenanceType>(
    defaultRoomType === 'artist' || defaultRoomType === 'debug' ? 'leave' : 'repair',
  );
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState('');

  const liveRooms = useLiveRooms().data ?? [];
  const makeupRooms = useMakeupRooms().data ?? [];
  const debugBoard = useAdminDebugSlotBoard(roomType === 'debug' ? startDate : '');
  const maintenanceList = useRoomMaintenanceList();
  const createMutation = useCreateRoomMaintenance();
  const finishMutation = useFinishRoomMaintenance();
  const deleteMutation = useDeleteRoomMaintenance();

  const targetOptions = useMemo(() => {
    if (roomType === 'live') return liveRooms.map((r) => ({ id: r.id, name: r.name }));
    if (roomType === 'makeup') return makeupRooms.map((r) => ({ id: r.id, name: r.name }));
    if (roomType === 'artist') {
      return MAKEUP_ARTIST_SLOT_TARGETS.map((a) => ({ id: a.id, name: a.name }));
    }
    return (debugBoard.data?.technicians ?? []).map((t) => ({
      id: t.technicianId,
      name: t.technicianName,
    }));
  }, [roomType, liveRooms, makeupRooms, debugBoard.data]);

  const effectiveTargetId = targetOptions.some((o) => o.id === targetId)
    ? targetId
    : (targetOptions[0]?.id ?? '');

  const typeOptions =
    roomType === 'artist' || roomType === 'debug' ? PERSON_TYPES : RESOURCE_TYPES;

  const handleRoomTypeChange = (next: MaintenanceRoomType) => {
    setRoomType(next);
    setTargetId('');
    setMaintenanceType(next === 'artist' || next === 'debug' ? 'leave' : 'repair');
    if (next === 'makeup' || next === 'artist') {
      setStartMinute(MAKEUP_SLOT_MINUTES[1].start);
      setEndMinute(MAKEUP_SLOT_MINUTES[5].end);
    } else if (next === 'debug') {
      setStartMinute(DEBUG_SLOT_MINUTES[1].start);
      setEndMinute(DEBUG_SLOT_MINUTES[9].end);
    } else {
      setStartMinute(0);
      setEndMinute(1440);
    }
  };

  const handleCreate = async () => {
    setFormError('');
    if (!effectiveTargetId) {
      setFormError('请选择管控对象');
      return;
    }
    if (!reason.trim()) {
      setFormError('请填写原因说明');
      return;
    }
    if (startDate > endDate) {
      setFormError('开始日期不能晚于结束日期');
      return;
    }
    const finalStart = wholeDay ? 0 : startMinute;
    const finalEnd = wholeDay ? 1440 : endMinute;
    if (finalStart >= finalEnd) {
      setFormError('结束时间必须晚于开始时间');
      return;
    }
    try {
      const res = await createMutation.mutateAsync({
        roomType,
        roomId: effectiveTargetId,
        startDate,
        endDate,
        startMinute: finalStart,
        endMinute: finalEnd,
        maintenanceType,
        reason: reason.trim(),
      });
      notifyActionSuccess(res.message, '维保规则已创建', { id: 'maint-rule-create' });
      setReason('');
      setFormError('');
      setDrawerTab('list');
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '创建失败'));
    }
  };

  const items = maintenanceList.data ?? [];
  const isGridQuickRecord = (item: { startDate: string; endDate: string; reason: string }) =>
    item.startDate === item.endDate &&
    (item.reason.startsWith('管理员批量') ||
      item.reason.startsWith('管理员关闭调试档期') ||
      item.reason === '档位暂停（管理员）');
  const filteredItems = items.filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (onlyMultiDayOrManual && isGridQuickRecord(item)) return false;
    return true;
  });
  const acting = finishMutation.isPending || deleteMutation.isPending;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader className="p-0 pb-3 border-b border-border/60">
          <SheetTitle className="text-base font-bold text-foreground">
            跨日维保 / 调休规则与台账
          </SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            统一管理直播间、化妆间、化妆师及调试师的跨日/整日关闭与调休记录
          </SheetDescription>
        </SheetHeader>

        <div className="flex items-center gap-1 rounded-md bg-muted p-0.5 self-start">
          <button
            type="button"
            onClick={() => setDrawerTab('create')}
            className={cn(
              'rounded px-3 py-1.5 text-xs font-medium transition-colors',
              drawerTab === 'create'
                ? 'bg-background text-foreground shadow-2xs font-semibold'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            新增跨日 / 整日规则
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab('list')}
            className={cn(
              'rounded px-3 py-1.5 text-xs font-medium transition-colors',
              drawerTab === 'list'
                ? 'bg-background text-foreground shadow-2xs font-semibold'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            记录台账（生效中 {items.filter((i) => i.status === 'active').length}）
          </button>
        </div>

        {drawerTab === 'create' ? (
          <div className="space-y-4 rounded-lg border border-border bg-card p-4">
            <div className="space-y-1.5">
              <Label className="text-xs">管控分类</Label>
              <div className="flex flex-wrap gap-1.5">
                {(['live', 'makeup', 'artist', 'debug'] as MaintenanceRoomType[]).map((rt) => (
                  <Button
                    key={rt}
                    type="button"
                    size="sm"
                    variant={roomType === rt ? 'default' : 'outline'}
                    onClick={() => handleRoomTypeChange(rt)}
                  >
                    {ROOM_TYPE_LABELS[rt]}
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs">目标对象</Label>
                <Select value={effectiveTargetId} onValueChange={setTargetId}>
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="请选择对象" />
                  </SelectTrigger>
                  <SelectContent>
                    {targetOptions.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id} className="text-xs">
                        {opt.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">规则类型</Label>
                <Select
                  value={maintenanceType}
                  onValueChange={(v) => setMaintenanceType(v as MaintenanceType)}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {typeOptions.map((t) => (
                      <SelectItem key={t} value={t} className="text-xs">
                        {MAINTENANCE_TYPE_LABELS[t]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs">开始日期</Label>
                <DateField
                  value={startDate}
                  onChange={(next) => {
                    setStartDate(next);
                    if (next && endDate && next > endDate) {
                      setEndDate(next);
                    }
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">结束日期</Label>
                <DateField value={endDate} onChange={setEndDate} />
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-xs">时段范围</Label>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={wholeDay ? 'default' : 'outline'}
                  onClick={() => setWholeDay(true)}
                >
                  整天（00:00–24:00）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={!wholeDay ? 'default' : 'outline'}
                  onClick={() => setWholeDay(false)}
                >
                  指定时段 / 档位
                </Button>
              </div>

              {!wholeDay && (
                <div className="grid gap-3 sm:grid-cols-2 pt-1">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">开始时刻</Label>
                    <Select
                      value={String(startMinute)}
                      onValueChange={(v) => setStartMinute(Number(v))}
                    >
                      <SelectTrigger className="h-9 text-xs tabular-nums">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {roomType === 'live'
                          ? HOUR_MINUTES.slice(0, 24).map((m) => (
                              <SelectItem key={m} value={String(m)} className="text-xs">
                                {formatMinutesToHHmm(m)}
                              </SelectItem>
                            ))
                          : roomType === 'debug'
                            ? DEBUG_SLOTS.map((s) => (
                                <SelectItem
                                  key={s.index}
                                  value={String(DEBUG_SLOT_MINUTES[s.index].start)}
                                  className="text-xs"
                                >
                                  {s.name}
                                </SelectItem>
                              ))
                            : MAKEUP_SLOTS.map((s) => (
                                <SelectItem
                                  key={s.index}
                                  value={String(MAKEUP_SLOT_MINUTES[s.index].start)}
                                  className="text-xs"
                                >
                                  {s.name}
                                </SelectItem>
                              ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">结束时刻</Label>
                    <Select
                      value={String(endMinute)}
                      onValueChange={(v) => setEndMinute(Number(v))}
                    >
                      <SelectTrigger className="h-9 text-xs tabular-nums">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {roomType === 'live'
                          ? HOUR_MINUTES.slice(1).map((m) => (
                              <SelectItem key={m} value={String(m)} className="text-xs">
                                {formatMinutesToHHmm(m)}
                              </SelectItem>
                            ))
                          : roomType === 'debug'
                            ? DEBUG_SLOTS.map((s) => (
                                <SelectItem
                                  key={s.index}
                                  value={String(DEBUG_SLOT_MINUTES[s.index].end)}
                                  className="text-xs"
                                >
                                  {s.name}
                                </SelectItem>
                              ))
                            : MAKEUP_SLOTS.map((s) => (
                                <SelectItem
                                  key={s.index}
                                  value={String(MAKEUP_SLOT_MINUTES[s.index].end)}
                                  className="text-xs"
                                >
                                  {s.name}
                                </SelectItem>
                              ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">原因说明（必填）</Label>
              <Input
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (formError) setFormError('');
                }}
                placeholder="例如：设备检修、人员调休、培训等"
                className="h-9 text-xs"
              />
            </div>

            {formError && (
              <p className="text-xs font-medium text-destructive">{formError}</p>
            )}

            <Button
              type="button"
              onClick={handleCreate}
              disabled={createMutation.isPending}
              className="w-full gap-1.5"
            >
              {createMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              创建规则
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(['active', 'finished', 'all'] as const).map((st) => (
                  <Button
                    key={st}
                    type="button"
                    size="sm"
                    variant={statusFilter === st ? 'default' : 'outline'}
                    onClick={() => setStatusFilter(st)}
                    className="h-7 text-xs"
                  >
                    {st === 'active' ? '生效中' : st === 'finished' ? '已结束' : '全部'}
                  </Button>
                ))}
              </div>
              <Button
                type="button"
                size="sm"
                variant={onlyMultiDayOrManual ? 'default' : 'outline'}
                onClick={() => setOnlyMultiDayOrManual((v) => !v)}
                className="h-7 text-xs"
              >
                {onlyMultiDayOrManual ? '已隐藏网格单格操作' : '仅看跨日/手动规则'}
              </Button>
            </div>

            <AsyncPanelShell
              isLoading={maintenanceList.isLoading}
              isError={maintenanceList.isError}
              onRetry={() => maintenanceList.refetch()}
              isEmpty={filteredItems.length === 0}
              loadingVariant="list"
              loadingRows={4}
              emptyTitle="暂无记录"
            >
              <div className="space-y-2">
                {filteredItems.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      'rounded-md border p-3 space-y-1.5 text-xs',
                      item.status === 'active'
                        ? 'border-border bg-card'
                        : 'border-border/60 bg-muted/30 opacity-75',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 text-xs font-semibold">
                          {ROOM_TYPE_LABELS[item.roomType]}
                        </span>
                        <span className="font-bold text-sm text-foreground truncate">
                          {item.roomName}
                        </span>
                      </div>
                      <span className="font-medium text-muted-foreground shrink-0">
                        {MAINTENANCE_TYPE_LABELS[item.maintenanceType]}
                      </span>
                    </div>
                    <div className="font-sans tabular-nums text-muted-foreground">
                      {item.startDate === item.endDate
                        ? item.startDate
                        : `${item.startDate} ~ ${item.endDate}`}{' '}
                      · {formatMaintenanceRange(item.startMinute, item.endMinute)}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-foreground truncate">{item.reason}</span>
                      {item.status === 'active' ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs px-2 gap-1"
                            disabled={acting}
                            onClick={async () => {
                              try {
                                const res = await finishMutation.mutateAsync(item.id);
                                notifyActionSuccess(res.message, '维保规则已结束', {
                                  id: `maint-finish-${item.id}`,
                                });
                              } catch (error) {
                                toast.error(extractApiErrorMessage(error, '操作失败'));
                              }
                            }}
                          >
                            <CheckCircle2 className="size-3.5" />
                            结束
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs px-2 text-destructive hover:text-destructive"
                            disabled={acting}
                            onClick={async () => {
                              try {
                                const res = await deleteMutation.mutateAsync(item.id);
                                notifyActionSuccess(res.message, '维保规则已删除', {
                                  id: `maint-delete-${item.id}`,
                                });
                              } catch (error) {
                                toast.error(extractApiErrorMessage(error, '删除失败'));
                              }
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground shrink-0">已结束</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </AsyncPanelShell>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
};

import { AlertTriangle, ChevronLeft, ChevronRight, Clock, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { ErrorState } from '@/components/states';
import {
  MakeupSlotPickerGrid,
  type MakeupSlotItemState,
} from '@/components/schedule/MakeupSlotPickerGrid';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  MAKEUP_ARTIST_OPTIONS,
  MAKEUP_SLOTS,
  getMakeupSlotName,
  type MakeupBookingSlotItem,
  type MakeupRoomItem,
} from '@shared/makeup-booking';
import {
  MAINTENANCE_TYPE_LABELS,
  formatMaintenanceRange,
  type MaintenanceBlock,
} from '@shared/room-maintenance';

interface MakeupPairingStepProps {
  canPairMakeup: boolean;
  canPairMakeupBySettings: boolean;
  loadedSettingsReady: boolean;
  pairEligibilityReason?: string;
  needMakeup: boolean;
  onNeedMakeupChange: (next: boolean) => void;
  pairDate: string;
  intervals: { startHour: number; endHour: number }[];
  recommendedSlot: number;
  allowedSlotIndexes: number[];
  makeupRooms: MakeupRoomItem[];
  makeupRoomId: string;
  makeupRoomName: string;
  onMakeupRoomChange: (roomId: string) => void;
  artistName: string;
  onArtistNameChange: (artist: string) => void;
  makeupSlotIndex: number;
  onMakeupSlotChange: (slotIndex: number) => void;
  makeupLoading: boolean;
  makeupSlotError: boolean;
  onRetryMakeupOccupancy: () => void;
  slotOccupant: (slotIndex: number) => MakeupBookingSlotItem | undefined;
  slotMaintenance: (slotIndex: number) => MaintenanceBlock | undefined;
  isArtistLocked: (artist: string, slotIndex: number) => boolean;
  isSlotOutOfWindow: (slotIndex: number) => boolean;
  isMakeupSlotUnavailable: (slotIndex: number) => boolean;
  selectedSlotOccupied: boolean;
  selectedSlotMaintenance: MaintenanceBlock | undefined;
  selectedSlotOutOfWindow: boolean;
  allMakeupSlotsUnavailable: boolean;
  alternativeMakeupRoom: MakeupRoomItem | undefined;
  step2MakeupReady: boolean;
  onBack: () => void;
  onNext: () => void;
}

/** Step 2 妆造联动设置面板 */
export function MakeupPairingStep({
  canPairMakeup,
  canPairMakeupBySettings,
  loadedSettingsReady,
  pairEligibilityReason,
  needMakeup,
  onNeedMakeupChange,
  pairDate,
  intervals,
  recommendedSlot,
  allowedSlotIndexes,
  makeupRooms,
  makeupRoomId,
  makeupRoomName,
  onMakeupRoomChange,
  artistName,
  onArtistNameChange,
  makeupSlotIndex,
  onMakeupSlotChange,
  makeupLoading,
  makeupSlotError,
  onRetryMakeupOccupancy,
  slotOccupant,
  slotMaintenance,
  isArtistLocked,
  isSlotOutOfWindow,
  isMakeupSlotUnavailable,
  selectedSlotOccupied,
  selectedSlotMaintenance,
  selectedSlotOutOfWindow,
  allMakeupSlotsUnavailable,
  alternativeMakeupRoom,
  step2MakeupReady,
  onBack,
  onNext,
}: MakeupPairingStepProps) {
  return (
    <div className="space-y-6">
      {!canPairMakeup ? (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-2">
          <p className="text-sm font-semibold text-foreground">本次预约不适用妆造联动</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {!canPairMakeupBySettings
              ? loadedSettingsReady
                ? '管理员已关闭妆造预约'
                : '系统设置尚未成功加载'
              : (pairEligibilityReason ?? '当前条件不支持联动妆造')}
            。
            {canPairMakeupBySettings && '提交后仍可到「妆造预约」页单独预约妆造档位。'}
          </p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3 rounded-lg border border-border px-4 py-3">
            <Checkbox
              id="need-makeup"
              checked={needMakeup}
              onCheckedChange={(v) => onNeedMakeupChange(v === true)}
            />
            <Label htmlFor="need-makeup" className="cursor-pointer text-sm font-medium">
              同时预约妆造档位（与直播一起提交，任一失败自动取消）
            </Label>
          </div>

          {needMakeup && (
            <div className="space-y-4">
              {recommendedSlot > 0 && (
                <div className="flex items-center gap-2 text-xs">
                  <Clock className="size-3.5 text-tone-attention-600" />
                  <span className="text-muted-foreground">
                    按 {intervals[0]?.startHour}:00 开播时间推荐：
                  </span>
                  <span className="px-2 py-0.5 rounded bg-tone-attention-50/90 text-tone-attention-950 border border-tone-attention-200/80 font-semibold">
                    {getMakeupSlotName(recommendedSlot)}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
                <div className="space-y-2">
                  <Label>化妆间</Label>
                  <Select value={makeupRoomId} onValueChange={onMakeupRoomChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择化妆间" />
                    </SelectTrigger>
                    <SelectContent>
                      {makeupRooms.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>妆造师</Label>
                  <Select value={artistName} onValueChange={onArtistNameChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择妆造师" />
                    </SelectTrigger>
                    <SelectContent>
                      {MAKEUP_ARTIST_OPTIONS.map((a) => {
                        const locked = makeupSlotIndex > 0 && isArtistLocked(a, makeupSlotIndex);
                        return (
                          <SelectItem key={a} value={a}>
                            {a}
                            {locked ? ' (该档已调休)' : ''}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>档位（{pairDate} · {makeupRoomName || '未选化妆间'}）</Label>
                  {makeupLoading && (
                    <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                      <Loader2 className="size-3.5 animate-spin" /> 加载档位状态…
                    </span>
                  )}
                </div>
                {makeupLoading || !makeupSlotError ? (
                  <MakeupSlotPickerGrid
                    loading={makeupLoading}
                    columnsClassName="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2"
                    onSelect={onMakeupSlotChange}
                    slots={MAKEUP_SLOTS.map((slot): MakeupSlotItemState => {
                      const occupant = slotOccupant(slot.index);
                      const mnt = slotMaintenance(slot.index);
                      const outOfWindow = isSlotOutOfWindow(slot.index);
                      const disabled = isMakeupSlotUnavailable(slot.index);
                      return {
                        slotIndex: slot.index,
                        slotName: slot.name,
                        selected: makeupSlotIndex === slot.index,
                        disabled,
                        recommended: slot.index === recommendedSlot,
                        outOfWindow,
                        availableLabel: '空闲可选',
                        title:
                          outOfWindow && intervals.length === 1
                            ? `妆造档位需在开播时间（${intervals[0].startHour}:00）前 2 小时内`
                            : mnt
                              ? `${mnt.roomName} ${formatMaintenanceRange(mnt.startMinute, mnt.endMinute)} ${MAINTENANCE_TYPE_LABELS[mnt.maintenanceType]}：${mnt.reason}`
                              : undefined,
                        occupant: occupant
                          ? {
                              summary: `已约 · ${occupant.associatedStreamer || occupant.artistName}`,
                            }
                          : undefined,
                        maintenance: mnt
                          ? {
                              label: MAINTENANCE_TYPE_LABELS[mnt.maintenanceType],
                            }
                          : undefined,
                      };
                    })}
                  />
                ) : (
                  <ErrorState
                    title="档位占用状态加载失败"
                    description="无法确认哪些档位已被预约——为避免撞档，已暂停档位选择。"
                    onRetry={onRetryMakeupOccupancy}
                  />
                )}
              </div>

              {allMakeupSlotsUnavailable && (
                <div className="rounded-md border border-tone-attention-200/80 bg-tone-attention-50/70 p-3 space-y-2">
                  <p className="text-xs font-semibold text-tone-attention-950 inline-flex items-center gap-1.5">
                    <AlertTriangle className="size-3.5" />
                    当前化妆间在开播窗口内没有可用档位
                  </p>
                  <p className="text-xs text-tone-attention-900/90 leading-relaxed">
                    5 个档位均不可用，请切换化妆间，或跳过妆造、只约直播间：
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {alternativeMakeupRoom && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onMakeupRoomChange(alternativeMakeupRoom.id)}
                      >
                        切换至 {alternativeMakeupRoom.name}
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => onNeedMakeupChange(false)}>
                      跳过妆造，仅预约直播间
                    </Button>
                  </div>
                </div>
              )}

              {selectedSlotOccupied && (
                <p className="text-xs text-destructive">
                  所选档位已被占用，请更换档位或化妆间。
                </p>
              )}
              {selectedSlotMaintenance && (
                <p className="text-xs text-destructive">
                  所选档位与维保重叠（{MAINTENANCE_TYPE_LABELS[selectedSlotMaintenance.maintenanceType]}：
                  {selectedSlotMaintenance.reason}），请更换档位或化妆间。
                </p>
              )}
              {selectedSlotOutOfWindow && (
                <p className="text-xs text-destructive">
                  所选档位不在开播前 2 小时窗口内，请选择推荐档位
                  {allowedSlotIndexes.length > 0
                    ? `（可选：${allowedSlotIndexes.map((i) => getMakeupSlotName(i)).join('、')}）`
                    : ''}
                  。
                </p>
              )}
            </div>
          )}
        </>
      )}

      <div className="flex items-center justify-between pt-2 border-t border-border">
        <Button variant="outline" onClick={onBack}>
          <ChevronLeft className="size-4" /> 上一步
        </Button>
        <Button onClick={onNext} disabled={!step2MakeupReady}>
          下一步：核对提交
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

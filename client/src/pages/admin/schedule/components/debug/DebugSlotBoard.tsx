import { useState, type FC } from 'react';
import { toast } from 'sonner';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { Lock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Image } from '@client/src/components/ui/image';
import { cn } from '@/lib/utils';
import { DateField } from '@/components/date-field';
import { AsyncPanelShell } from '@/components/states';
import { useCancelDebugBooking, useDebugSchedule, useMaintenanceBlocks } from '@/api/booking-queries';
import { getBeijingDateStr } from '@shared/booking-window';
import {
  DEBUG_SLOTS,
  DEBUG_SLOT_MINUTES,
  DEBUG_VERDICT_LABELS,
  DEBUG_FEEDBACK_GRADE_LABELS,
  isDebugFeedbackGrade,
  isDebugSlotStarted,
  type DebugScheduleSlot,
  type DebugSlotOccupant,
  type DebugSlotState,
} from '@shared/debug-booking';
import {
  MAINTENANCE_TYPE_LABELS,
  formatMaintenanceRange,
  type MaintenanceBlock,
} from '@shared/room-maintenance';
import DebugSlotLabel from './DebugSlotLabel';
import { extractApiErrorMessage } from '@/lib/api-error';

/**
 * 调试档期板（按日期定位）：管理员与运营在「排班总览」的视图切换「调试」页签进入
 * （`canViewDebug`），查看某日「在岗调试师 × 九个调试档期」的占用与各格状态。
 * 强制取消是这个面板唯一的管理动作，只对管理员渲染（`canForceCancel`）；运营侧只读。
 * **它是这个功能的唯一入口。**（档期板自带日期选择，不跟随总览的周导航）
 *
 * **为什么必须有这一段**：服务端的取消豁免（管理员可取消**已开始／已过**的档期）在工单 04 就落地了，
 * 但 UI 一直不可达——运营侧「我的调试预约」只列自己的单，管理员在那里既看不到别人的预约，
 * 也拿不到 id 去发起取消。**出口存在而入口缺失，从使用者角度等于出口不存在**，
 * 会导致历史脏数据无法从界面清理（见 `docs/adr/0011-board-rows-are-on-duty-union-booked.md`）。
 *
 * **行 = 在岗成员 ∪ 该日有预约的成员**。前半句由在岗规则决定（平日全部在职成员；
 * 周末默认休息，管理员逐档加开后才会出现档期）；后半句是「停用不改写历史」的兑现点：成员离册后，他在职期间的行仍会渲染，
 * 因此当天已占用的格子仍然可被强制取消。`serving` 只表示「该日是否排班日」，不参与渲染门。
 *
 * **它不是工单 13 范围里的「调试排班总览」**：那段要求「按日／周查看 + 待确认高亮 + 反馈缺失标记」，
 * 经拍板**有意不做**（理由见工单 13 补记 A）。这里只做「按日查看占用与四态」，
 * 仅为承载取消入口所需的最小视图。
 *
 * **四态直接取自档期响应，前端不重新推导**：服务端的优先级是
 * `已占用 > 已暂停 > 已过 > 空闲`，因此**过去但已被占用**的档仍显示为已占用（可被强制取消）。
 * 唯一的例外是「已开始」标记——服务端不返回它，仍由前端按档期起始时刻判断。
 */

/** 各格状态的展示口径（键与档期响应里的状态一一对应） */
const SLOT_STATE_LABELS: Record<DebugSlotState, string> = {
  available: '空闲',
  booked: '已占用',
  suspended: '已暂停',
  closed: '休息',
  past: '已过',
};

/**
 * 视觉口径：空闲接近留白（不堆灰色文字块）、已占用是实底卡片、已暂停走琥珀色提示、
 * 休息与已过走中性压暗。
 */
const SLOT_STATE_CLASSES: Record<DebugSlotState, string> = {
  // 空闲：纯净通透无字（AGENTS.md §2.2）。本板上空闲格不可点，因此不给 hover 态
  available: 'border-transparent bg-transparent',
  booked: 'border-border bg-card hover:border-primary/50 cursor-pointer',
  suspended: 'border-tone-attention-200/80 bg-tone-attention-50/85',
  closed: 'border-border/60 bg-muted/30 text-muted-foreground',
  past: 'border-border/60 bg-muted/30',
};

const CELL_CLASSES =
  'flex h-full min-h-[54px] w-full flex-col justify-center gap-0.5 rounded-md border px-2 py-1.5 text-left transition-colors';

/** 待查看详情的档期（档期板上的一个已占用格，图与判定字段随档期响应下发） */
interface SlotDetailTarget {
  technicianName: string;
  slotName: string;
  bookingId: string;
  streamerNickname: string;
  operatorName: string;
  isNewbie: boolean;
  beforeImage?: string | null;
  onsiteImage?: string | null;
  feedbackImage?: string | null;
  verdict?: DebugSlotOccupant['verdict'];
  feedbackGrade?: DebugSlotOccupant['feedbackGrade'];
}

/** 判定徽章：守约=绿、迟到=黄、未调试=红、待确认=灰（tone 令牌） */
const VerdictBadge: FC<{ verdict?: SlotDetailTarget['verdict'] }> = ({ verdict }) => {
  if (!verdict) {
    return (
      <Badge variant="secondary" className="rounded">
        待确认
      </Badge>
    );
  }
  if (verdict === 'normal') {
    return (
      <Badge className="rounded border border-tone-ok-200 bg-tone-ok-50 text-tone-ok-800">
        {DEBUG_VERDICT_LABELS.normal}
      </Badge>
    );
  }
  if (verdict === 'late') {
    return (
      <Badge className="rounded border border-tone-attention-200 bg-tone-attention-50 text-tone-attention-800">
        {DEBUG_VERDICT_LABELS.late}
      </Badge>
    );
  }
  return (
    <Badge className="rounded border border-tone-breach-200 bg-tone-breach-50 text-tone-breach-800">
      {DEBUG_VERDICT_LABELS.undebugged}
    </Badge>
  );
};

/** 详情弹窗里的单张图：有图 → 缩略图 + 点击放大；无图 → placeholder */
const DetailImage: FC<{ label: string; url?: string | null; onZoom: (url: string) => void }> = ({
  label,
  url,
  onZoom,
}) => (
  <div className="space-y-1.5">
    <p className="text-xs font-semibold text-muted-foreground">
      {label}
    </p>
    {url ? (
      <button
        type="button"
        onClick={() => onZoom(url)}
        className="block w-full cursor-pointer"
        title="点击查看大图"
      >
        <Image
          src={url}
          alt={label}
          className="max-h-40 w-full rounded-md border border-border object-contain"
        />
      </button>
    ) : (
      <div className="flex h-20 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">
        未上传
      </div>
    )}
  </div>
);

/** 寻找该调试师指定档位的维保块 */
function findDebugMaintenance(
  blocks: MaintenanceBlock[],
  technicianId: string,
  slotIndex: number,
): MaintenanceBlock | undefined {
  const slotRange = DEBUG_SLOT_MINUTES[slotIndex];
  if (!slotRange) return undefined;
  return blocks.find(
    (b) =>
      b.roomType === 'debug' &&
      b.roomId === technicianId &&
      b.startMinute < slotRange.end &&
      b.endMinute > slotRange.start,
  );
}

/** 单个档期格 */
const SlotCell: FC<{
  date: string;
  technicianName: string;
  technicianId: string;
  slot: DebugScheduleSlot;
  maintenance?: MaintenanceBlock;
  onOpenDetail: (target: SlotDetailTarget) => void;
}> = ({ date, technicianName, slot, maintenance, onOpenDetail }) => {
  const occupant: DebugSlotOccupant | null = slot.occupant;

  if (slot.state === 'booked' && occupant) {
    return (
      <button
        type="button"
        data-slot-state={slot.state}
        title={`${occupant.streamerNickname}${occupant.isOnlineStreamer === true ? '（线上）' : ''} · 运营 ${occupant.operatorName} · 点击查看详情`}
        onClick={() =>
          onOpenDetail({
            technicianName,
            slotName: slot.slotName,
            bookingId: occupant.id,
            streamerNickname: occupant.streamerNickname,
            operatorName: occupant.operatorName,
            isNewbie: occupant.isNewbie,
            beforeImage: occupant.beforeImage,
            onsiteImage: occupant.onsiteImage,
            feedbackImage: occupant.feedbackImage,
            verdict: occupant.verdict,
            feedbackGrade: occupant.feedbackGrade,
          })
        }
        className={cn(CELL_CLASSES, SLOT_STATE_CLASSES.booked)}
      >
        <span className="truncate text-xs font-semibold leading-tight">
          {occupant.streamerNickname}
        </span>
        <span className="truncate text-xs leading-tight text-muted-foreground">
          运营 {occupant.operatorName}
          {occupant.isOnlineStreamer === true && (
            <span className="text-tone-type-online-700"> · 线上</span>
          )}
        </span>
        {isDebugSlotStarted(date, slot.slotIndex) && (
          <Badge
            variant="outline"
            className="mt-0.5 w-fit rounded px-1 py-0 text-xs leading-4"
          >
            已开始
          </Badge>
        )}
      </button>
    );
  }

  // 已暂停格：优先匹配维保块，使用与化妆师调休一致的斜条纹 + Lock 图标渲染
  if (slot.state === 'suspended' && maintenance) {
    const displayLabel = maintenance.reason || '调试档期暂停';
    return (
      <div
        title={`${maintenance.roomName || '调试师'} ${formatMaintenanceRange(maintenance.startMinute, maintenance.endMinute)} ${MAINTENANCE_TYPE_LABELS[maintenance.maintenanceType]}：${maintenance.reason}${maintenance.contactPerson ? `（负责人：${maintenance.contactPerson}）` : ''}`}
        className="maintenance-stripes flex h-full min-h-[54px] w-full flex-col items-center justify-center gap-1 rounded-md border border-border/60 text-xs text-muted-foreground cursor-help"
      >
        <Lock className="size-3 text-muted-foreground/80" />
        <span className="truncate max-w-[90%] text-center px-0.5 font-medium">
          {displayLabel}
        </span>
      </div>
    );
  }

  return (
    <div
      data-slot-state={slot.state}
      title={slot.state === 'suspended' ? '已暂停' : SLOT_STATE_LABELS[slot.state]}
      className={cn(CELL_CLASSES, SLOT_STATE_CLASSES[slot.state])}
    >
      {slot.state !== 'available' && (
        <span className="text-xs font-semibold text-muted-foreground">
          {SLOT_STATE_LABELS[slot.state]}
        </span>
      )}
    </div>
  );
};

const DebugSlotBoard: FC<{ canForceCancel: boolean }> = ({ canForceCancel }) => {
  const [date, setDate] = useState(() => getBeijingDateStr(new Date()));
  const schedule = useDebugSchedule(date);
  const cancel = useCancelDebugBooking();

  const [detail, setDetail] = useState<SlotDetailTarget | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [reason, setReason] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const maintenanceQuery = useMaintenanceBlocks(date);
  const maintenanceBlocks = maintenanceQuery.data ?? [];

  const technicians = schedule.data?.technicians ?? [];
  const bookedCount = technicians.reduce(
    (sum, tech) =>
      sum + tech.slots.filter((slot) => slot.state === 'booked').length,
    0,
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {canForceCancel
            ? '运营只能取消未开始的档期；已开始／已过的档期在这里由管理员强制取消，原因记入审计'
            : '只读视图：档期取消请在「我的调试预约」操作'}
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="debug-board-date">日期</Label>
          <DateField
            id="debug-board-date"
            value={date}
            onChange={setDate}
            className="w-44"
          />
        </div>
      </div>

      {/*
        渲染门判**行数**而不是 `serving`：行 = 在岗成员 ∪ 该日有预约的成员。
        已停用成员在职期间的行必须仍然渲染——否则他当时的已占用格子会从唯一的清理入口上消失。
        `serving` 仍是「该日是否排班日」，「不是排班日」的文案由外壳的 emptyTitle 承担。
      */}
      <AsyncPanelShell
        isLoading={schedule.isLoading}
        isError={schedule.isError}
        onRetry={() => schedule.refetch()}
        isEmpty={Boolean(schedule.data) && technicians.length === 0}
        loadingVariant="list"
        loadingRows={3}
        emptyTitle="该日没有调试档期（周末默认休息，可由管理员在「时段管控」加开）。"
      >
          {bookedCount === 0 && (
            <p className="text-sm text-muted-foreground">该日暂无被占用的档期。</p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-separate border-spacing-1">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="w-16 px-1 pb-1 text-left text-xs font-semibold text-muted-foreground"
                  >
                    调试师
                  </th>
                  {DEBUG_SLOTS.map((slot) => (
                    <th
                      key={slot.index}
                      scope="col"
                      className="px-1 pb-1 text-left text-xs font-semibold text-muted-foreground"
                    >
                      {/* 档号与时段分两行：窄列下更可读。文案来自共享单源，本处只决定排布 */}
                      <DebugSlotLabel slotIndex={slot.index} variant="stacked" />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {technicians.map((tech) => (
                  <tr key={tech.technicianId}>
                    <th
                      scope="row"
                      className="whitespace-nowrap px-1 text-left align-middle text-xs font-bold"
                    >
                      {tech.technicianName}
                    </th>
                    {tech.slots.map((slot) => (
                      <td key={slot.slotIndex} className="p-0 align-top">
                        <SlotCell
                          date={date}
                          technicianName={tech.technicianName}
                          technicianId={tech.technicianId}
                          slot={slot}
                          maintenance={
                            slot.state === 'suspended'
                              ? findDebugMaintenance(maintenanceBlocks, tech.technicianId, slot.slotIndex)
                              : undefined
                          }
                          onOpenDetail={(next) => {
                            setDetail(next);
                            setConfirmingCancel(false);
                            setReason('');
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
      </AsyncPanelShell>

      {/* 档期详情：判定徽章 + 三图缩略（点开 lightbox 大图）；强制取消收为次级动作 */}
      <Dialog
        open={!!detail}
        onOpenChange={(open) => {
          if (!open) {
            setDetail(null);
            setConfirmingCancel(false);
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>调试档期详情</DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-foreground">
                  {detail.streamerNickname}
                </span>
                {detail.isNewbie && (
                  <Badge variant="secondary" className="rounded">
                    新人
                  </Badge>
                )}
                <VerdictBadge verdict={detail.verdict} />
                {detail.feedbackGrade && isDebugFeedbackGrade(detail.feedbackGrade) && (
                  <Badge variant="outline" className="rounded">
                    反馈：{DEBUG_FEEDBACK_GRADE_LABELS[detail.feedbackGrade]}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {date} {detail.slotName} · {detail.technicianName}
                （预约运营 {detail.operatorName}）
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <DetailImage label="调试前" url={detail.beforeImage} onZoom={setPreviewUrl} />
                <DetailImage label="现场（打卡）" url={detail.onsiteImage} onZoom={setPreviewUrl} />
                <DetailImage label="反馈" url={detail.feedbackImage} onZoom={setPreviewUrl} />
              </div>
              {canForceCancel && confirmingCancel && (
                <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3">
                  <Label htmlFor="force-cancel-reason">取消原因（必填）</Label>
                  <Textarea
                    id="force-cancel-reason"
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="例如：重复录入，需释放该档期"
                  />
                  <p className="text-xs text-muted-foreground">
                    取消后该档期占用立即释放、视为已取消不再计爽约；原因会以「管理员强制取消」记入审计。
                  </p>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDetail(null);
                setConfirmingCancel(false);
              }}
            >
              关闭
            </Button>
            {canForceCancel &&
              (!confirmingCancel ? (
                <Button
                  type="button"
                  variant="outline"
                  className="text-destructive hover:text-destructive"
                  onClick={() => setConfirmingCancel(true)}
                >
                  强制取消
                </Button>
              ) : (
                <Button
                  type="button"
                  disabled={!reason.trim() || cancel.isPending}
                  onClick={async () => {
                    if (!detail) return;
                    try {
                      const res = await cancel.mutateAsync({
                        id: detail.bookingId,
                        reason: reason.trim(),
                      });
                      notifyActionSuccess(res.message, '已取消该调试预约', {
                        id: `debug-cancel-${detail.bookingId}`,
                      });
                      setDetail(null);
                      setConfirmingCancel(false);
                    } catch (error) {
                      toast.error(extractApiErrorMessage(error, '取消失败'));
                    }
                  }}
                >
                  {cancel.isPending ? '提交中…' : '确认强制取消'}
                </Button>
              ))}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 三图放大查看（沿用 BanLiftRecordsSection 的 Dialog + max-h 形态，不引新依赖） */}
      <Dialog
        open={!!previewUrl}
        onOpenChange={(o) => {
          if (!o) setPreviewUrl(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          {previewUrl ? (
            <Image
              src={previewUrl}
              alt="调试档期图片"
              className="w-full max-h-[70vh] rounded-md border border-border object-contain"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default DebugSlotBoard;

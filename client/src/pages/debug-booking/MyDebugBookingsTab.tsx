import { useState, type FC } from 'react';
import { toast } from 'sonner';
import { BookingFilterBar } from '@/components/booking-filter-bar';
import { StatusDot } from '@/components/status-dot';
import { HintTooltip } from '@/components/hint-tooltip';
import { FieldChip } from '@/components/business-ui/field-chip';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@client/src/components/ui/dialog';
import { Label } from '@client/src/components/ui/label';
import { Textarea } from '@client/src/components/ui/textarea';
import { ImageUploadSlot } from '@/components/image-upload-slot';
import { useImageUpload } from '@/hooks/use-image-upload';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import {
  LoadingState,
  EmptyState,
  ErrorState,
} from '@/components/states';
import {
  useCancelDebugBooking,
  useMyDebugBans,
  useMyDebugBookings,
  useSubmitDebugBanAppeal,
  useSubmitDebugFeedback,
} from '@/api/booking-queries';
import {
  DEBUG_ATTRIBUTION_LABELS,
  DEBUG_BAN_TIER_LABELS,
  DEBUG_FEEDBACK_GRADES,
  DEBUG_FEEDBACK_GRADE_LABELS,
  DEBUG_TYPE_LABELS,
  DEBUG_VERDICT_LABELS,
  isDebugSlotStarted,
  requiresDebugFeedback,
  isDebugged,
  type DebugBanItem,
  type DebugFeedbackGrade,
  type MyDebugBookingItem,
} from '@shared/debug-booking';
import { Image } from '@client/src/components/ui/image';

const STATUS_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'confirmed', label: '已确认' },
  { value: 'cancelled', label: '已取消' },
] as const;

/** 履约判定徽标：待确认、已调试、迟到、未调试（含责任归属） */
function VerdictBadge({ item }: { item: MyDebugBookingItem }) {
  if (!item.verdict) {
    return (
      <Badge variant="secondary" className="rounded">
        待确认
      </Badge>
    );
  }
  if (isDebugged(item.verdict)) {
    return (
      <Badge variant="secondary" className="rounded">
        {DEBUG_VERDICT_LABELS[item.verdict]}
        {item.verdict === 'late' && item.lateMinutes !== null
          ? ` ${item.lateMinutes} 分钟`
          : ''}
      </Badge>
    );
  }
  return (
    <Badge variant="destructive" className="rounded">
      {DEBUG_VERDICT_LABELS.undebugged}
      {item.attribution ? `·${DEBUG_ATTRIBUTION_LABELS[item.attribution]}` : ''}
    </Badge>
  );
}

const MyDebugBookingsTab: FC = () => {
  const [status, setStatus] = useState<string>('all');
  const bookings = useMyDebugBookings(status);
  const bans = useMyDebugBans();
  const cancel = useCancelDebugBooking();
  const feedback = useSubmitDebugFeedback();
  const appeal = useSubmitDebugBanAppeal();

  const [cancelTarget, setCancelTarget] = useState<MyDebugBookingItem | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [feedbackTarget, setFeedbackTarget] =
    useState<MyDebugBookingItem | null>(null);
  const [feedbackGrade, setFeedbackGrade] =
    useState<DebugFeedbackGrade>('good');
  const [feedbackComment, setFeedbackComment] = useState('');
  const [appealTarget, setAppealTarget] = useState<DebugBanItem | null>(null);
  const [appealReason, setAppealReason] = useState('');

  // 目标是"这条调试预约"；补传既有反馈时用它的图作为初值
  const feedbackUpload = useImageUpload({
    targetId: feedbackTarget?.id ?? null,
    initialUrl: feedbackTarget?.feedbackImage ?? '',
    errorMessage: '图片上传失败',
    successMessage: '图片已上传',
  });
  const feedbackImage = feedbackUpload.url;

  // 生效中的封禁：申诉入口据此渲染（只会有一条"最重"，但按列表处理更稳）
  const activeBans = (bans.data?.items ?? []).filter((item) => item.active);

  const closeFeedback = () => {
    setFeedbackTarget(null);
    feedbackUpload.setUrl('');
    setFeedbackGrade('good');
    setFeedbackComment('');
  };

  return (
    <div className="space-y-4">
      {bans.data && bans.data.strikeCount > 0 && (
        <div className="rounded-lg border border-border bg-card px-4 py-3 text-[13px]">
          累计爽约 <span className="font-sans tabular-nums font-bold">{bans.data.strikeCount}</span> 次
          {bans.data.nextThreshold !== null && bans.data.remainingToNext !== null && (
            <span className="ml-1 text-muted-foreground">
              （距下一档阈值还差 {bans.data.remainingToNext} 次）
            </span>
          )}
        </div>
      )}

      {/*
        生效中的封禁 + 申诉入口。
        创建页的横幅写着「可在我的调试预约页提交申诉」，入口必须在这里真实存在，
        否则运营被封禁时照着提示找不到功能，而申诉又是他唯一的救济通道。
      */}
      {activeBans.length > 0 && (
        <div className="space-y-2 rounded-lg border border-tone-danger-200/80 bg-tone-danger-50/85 px-4 py-3 text-[13px] text-tone-danger-900">
          {activeBans.map((ban) => (
            <div
              key={ban.id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span>
                <span className="font-bold">
                  {DEBUG_BAN_TIER_LABELS[ban.tier]}
                </span>
                {ban.until ? `（至 ${ban.until.slice(0, 10)}）` : '（永久）'}
                <span className="ml-1 text-tone-danger-800/80">
                  累计爽约 {ban.noShowCount} 次触发，期间无法新建调试预约
                </span>
              </span>
              {ban.appealStatus === 'pending' ? (
                <Badge variant="secondary" className="rounded">
                  申诉处理中
                </Badge>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setAppealTarget(ban);
                    setAppealReason('');
                  }}
                >
                  {ban.appealStatus === 'rejected' ? '再次申诉' : '提交申诉'}
                </Button>
              )}
            </div>
          ))}
          {activeBans.some((ban) => ban.appealStatus === 'rejected') && (
            <p className="text-xs text-tone-danger-800/80">
              申诉被驳回后仍可补充说明再次提交；管理员解除后会立即恢复预约资格。
            </p>
          )}
        </div>
      )}

      <BookingFilterBar options={STATUS_FILTERS} value={status} onChange={setStatus} />

      {bookings.isLoading && <LoadingState variant="list" rows={3} />}
      {bookings.isError && (
        <ErrorState
          onRetry={() => {
            void bookings.refetch();
          }}
        />
      )}
      {!bookings.isLoading &&
        !bookings.isError &&
        (bookings.data?.length ?? 0) === 0 && (
          <EmptyState title="暂无调试预约" />
        )}

      <div className="space-y-2">
        {(bookings.data ?? []).map((item) => {
          // 档期开始后运营不可自行取消（事后取消会洗掉爽约判定）
          const cancelDisabled =
            item.status !== 'confirmed' || isDebugSlotStarted(item.bookingDate, item.slotIndex);
          const feedbackDue =
            item.status === 'confirmed' && requiresDebugFeedback(item.verdict);
          const canUploadFeedback = feedbackDue;
          return (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-bold leading-tight">
                    {item.streamerNickname}
                  </span>
                  {item.isOnlineStreamer === true && (
                    <FieldChip family="type-online">线上主播</FieldChip>
                  )}
                  <span className="font-sans text-xs font-bold tabular-nums text-muted-foreground">
                    {item.bookingDate} {item.slotName}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{item.technicianName}</span>
                  <span>·</span>
                  <span>
                    {item.debugTypes.map((t) => DEBUG_TYPE_LABELS[t]).join('、') || '—'}
                  </span>
                  {item.cancelReason && (
                    <>
                      <span>·</span>
                      <span className="truncate">取消原因：{item.cancelReason}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <StatusDot status={item.status as 'confirmed' | 'cancelled'} />
                <VerdictBadge item={item} />
                {item.status === 'confirmed' && (
                  <HintTooltip
                    content={cancelDisabled ? '档期已开始，请联系管理员处理' : undefined}
                    wrapDisabled={cancelDisabled}
                  >
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={cancelDisabled}
                      onClick={() => {
                        setCancelTarget(item);
                        setCancelReason('');
                      }}
                    >
                      取消
                    </Button>
                  </HintTooltip>
                )}
                {canUploadFeedback && (
                  <Button
                    type="button"
                    size="sm"
                    variant={item.feedbackAt ? 'outline' : 'default'}
                    onClick={() => {
                      // 补传即修改：把既有反馈带进表单，避免"改一个字要重填全部"
                      setFeedbackTarget(item);
                      setFeedbackGrade(item.feedbackGrade ?? 'good');
                      setFeedbackComment(item.feedbackComment ?? '');
                    }}
                  >
                    {item.feedbackAt ? '修改反馈' : '上传反馈'}
                  </Button>
                )}
                {item.status === 'confirmed' && isDebugSlotStarted(item.bookingDate, item.slotIndex) && !item.verdict && (
                  <Badge variant="outline" className="rounded">
                    待调试师确认
                  </Badge>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* 取消：原因必填 */}
      <Dialog open={!!cancelTarget} onOpenChange={(open) => !open && setCancelTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>取消调试预约</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {cancelTarget?.bookingDate} {cancelTarget?.slotName} ·{' '}
              {cancelTarget?.streamerNickname}
            </p>
            <Label htmlFor="cancel-reason">取消原因（必填）</Label>
            <Textarea
              id="cancel-reason"
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="请说明取消原因"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCancelTarget(null)}
            >
              再想想
            </Button>
            <Button
              type="button"
              disabled={!cancelReason.trim() || cancel.isPending}
              onClick={async () => {
                if (!cancelTarget) return;
                try {
                  const res = await cancel.mutateAsync({
                    id: cancelTarget.id,
                    reason: cancelReason.trim(),
                  });
                  notifyActionSuccess(res.message, '调试预约已取消', {
                    id: `debug-cancel-${cancelTarget.id}`,
                  });
                  setCancelTarget(null);
                } catch (error) {
                  toast.error(extractApiErrorMessage(error, '取消失败'));
                }
              }}
            >
              {cancel.isPending ? '提交中…' : '确认取消'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 反馈：照片 + 评价必填，建议选填；超 24 小时仍可补传 */}
      <Dialog open={!!feedbackTarget} onOpenChange={(open) => !open && closeFeedback()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>上传调试反馈</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {feedbackTarget?.bookingDate} {feedbackTarget?.slotName} ·{' '}
              {feedbackTarget?.streamerNickname}
            </p>
            {/* 前后对照：左侧调试前照片（运营在创建时提交），右侧本次要传的调试后照片 */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>调试前照片</Label>
                {feedbackTarget?.beforeImage ? (
                  <Image
                    src={feedbackTarget.beforeImage}
                    alt="调试前照片"
                    className="max-h-40 rounded-md border border-border object-contain"
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    该预约创建于调试前照片上线之前，没有这张图
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="feedback-image">调试后照片（必填）</Label>
                <ImageUploadSlot
                  id="feedback-image"
                  value={feedbackImage}
                  uploading={feedbackUpload.uploading}
                  onPickFile={(file) => feedbackUpload.pick(file)}
                  previewAlt="调试后照片"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>调试评价（必填）</Label>
              <div className="flex flex-wrap gap-2">
                {DEBUG_FEEDBACK_GRADES.map((grade) => (
                  <Button
                    key={grade}
                    type="button"
                    size="sm"
                    variant={feedbackGrade === grade ? 'default' : 'outline'}
                    onClick={() => setFeedbackGrade(grade)}
                  >
                    {DEBUG_FEEDBACK_GRADE_LABELS[grade]}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="feedback-comment">建议（选填）</Label>
              <Textarea
                id="feedback-comment"
                rows={2}
                value={feedbackComment}
                onChange={(e) => setFeedbackComment(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeFeedback}>
              取消
            </Button>
            <Button
              type="button"
              disabled={!feedbackImage || feedbackUpload.pendingCount > 0 || feedback.isPending}
              onClick={async () => {
                if (!feedbackTarget) return;
                try {
                  const res = await feedback.mutateAsync({
                    id: feedbackTarget.id,
                    body: {
                      feedbackImage,
                      feedbackGrade,
                      feedbackComment: feedbackComment.trim() || undefined,
                    },
                  });
                  notifyActionSuccess(res.message, '调试预约已取消', {
                    id: `debug-cancel-${cancelTarget.id}`,
                  });
                  closeFeedback();
                } catch (error) {
                  toast.error(extractApiErrorMessage(error, '反馈提交失败'));
                }
              }}
            >
              {feedback.isPending ? '提交中…' : '提交反馈'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 申诉：文字说明必填；通过则解除对应封禁（累计爽约次数不变） */}
      <Dialog
        open={!!appealTarget}
        onOpenChange={(open) => !open && setAppealTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>提交封禁申诉</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {appealTarget && (
              <p className="text-sm text-muted-foreground">
                {DEBUG_BAN_TIER_LABELS[appealTarget.tier]}
                {appealTarget.until
                  ? `（至 ${appealTarget.until.slice(0, 10)}）`
                  : '（永久）'}
                · 累计爽约 {appealTarget.noShowCount} 次触发
              </p>
            )}
            {appealTarget?.appealStatus === 'rejected' &&
              appealTarget.appealReason && (
                <p className="text-xs text-muted-foreground">
                  上次申诉说明：{appealTarget.appealReason}（已驳回）
                </p>
              )}
            <Label htmlFor="appeal-reason">申诉说明（必填）</Label>
            <Textarea
              id="appeal-reason"
              rows={3}
              value={appealReason}
              onChange={(e) => setAppealReason(e.target.value)}
              placeholder="请说明情况，例如爽约的客观原因"
            />
            <p className="text-xs text-muted-foreground">
              申诉通过会解除这条封禁，但不会减少累计爽约次数。
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAppealTarget(null)}
            >
              再想想
            </Button>
            <Button
              type="button"
              disabled={!appealReason.trim() || appeal.isPending}
              onClick={async () => {
                if (!appealTarget) return;
                try {
                  const res = await appeal.mutateAsync({
                    id: appealTarget.id,
                    reason: appealReason.trim(),
                  });
                  notifyActionSuccess(res.message, '调试预约已取消', {
                    id: `debug-cancel-${cancelTarget.id}`,
                  });
                  setAppealTarget(null);
                } catch (error) {
                  toast.error(extractApiErrorMessage(error, '申诉提交失败'));
                }
              }}
            >
              {appeal.isPending ? '提交中…' : '提交申诉'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default MyDebugBookingsTab;

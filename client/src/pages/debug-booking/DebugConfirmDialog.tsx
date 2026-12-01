import { useState, type FC } from 'react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@client/src/components/ui/dialog';
import { Input } from '@client/src/components/ui/input';
import { Label } from '@client/src/components/ui/label';
import { Textarea } from '@client/src/components/ui/textarea';
import { useConfirmDebugBooking } from '@/api/booking-queries';
import { useImageUpload } from '@/hooks/use-image-upload';
import {
  DEBUG_ATTRIBUTION_LABELS,
  DEBUG_ATTRIBUTIONS,
  DEBUG_VERDICT_LABELS,
  type DebugAttribution,
  type DebugConfirmationResponse,
  type DebugVerdict,
} from '@shared/debug-booking';
import { Image } from '@client/src/components/ui/image';

/**
 * 确认弹窗只需要这几个字段即可工作。
 * 收窄成结构类型（而不是直接吃 `MyDebugBookingItem`）是为了让**管理端补录**复用同一个组件——
 * 待确认列表的行是另一种出参，但确认走的是同一个接口、同一套校验。
 */
export interface DebugConfirmTarget {
  id: string;
  bookingDate: string;
  slotName: string;
  streamerNickname: string;
  operatorName: string;
}

/**
 * 调试确认弹窗（三态）。
 *
 * 与服务端的条件必填**逐条对齐**，让用户在这里就被拦住，而不是提交后吃一个 400：
 * 已调试 → 现场图片必填；迟到 → 分钟数选填；未调试 → 归属必选，选「其他」必填文字。
 */
const DebugConfirmDialog: FC<{
  target: DebugConfirmTarget | null;
  onClose: () => void;
  onConfirmed: (res: DebugConfirmationResponse, target: DebugConfirmTarget) => void;
}> = ({ target, onClose, onConfirmed }) => {
  const [verdict, setVerdict] = useState<DebugVerdict>('normal');
  const [lateMinutes, setLateMinutes] = useState('');
  const [attribution, setAttribution] = useState<DebugAttribution | ''>('');
  const [attributionNote, setAttributionNote] = useState('');

  const confirm = useConfirmDebugBooking();

  // 目标是"本次确认的预约"：切到下一条任务时，上一条的现场图不会跟过来
  const onsiteUpload = useImageUpload({
    targetId: target?.id ?? null,
    errorMessage: '图片上传失败',
    successMessage: '现场图片已上传',
  });
  const onsiteImage = onsiteUpload.url;

  const reset = () => {
    setVerdict('normal');
    onsiteUpload.setUrl('');
    setLateMinutes('');
    setAttribution('');
    setAttributionNote('');
  };

  const close = () => {
    reset();
    onClose();
  };

  /** 与服务端一致的前端校验 */
  const submit = async () => {
    if (!target) return;
    if (verdict === 'normal' && !onsiteImage) {
      toast.error('已调试必须上传现场图片');
      return;
    }
    if (verdict === 'undebugged' && !attribution) {
      toast.error('未调试必须选择责任归属');
      return;
    }
    if (verdict === 'undebugged' && attribution === 'other' && !attributionNote.trim()) {
      toast.error('责任归属选择「其他」时必须填写说明');
      return;
    }

    const minutes = lateMinutes.trim() === '' ? undefined : Number(lateMinutes);
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      toast.error('迟到分钟数必须是 0–1440 的整数');
      return;
    }

    try {
      const res = await confirm.mutateAsync({
        id: target.id,
        body: {
          verdict,
          onsiteImage: verdict === 'normal' ? onsiteImage : onsiteImage || undefined,
          lateMinutes: verdict === 'late' ? minutes : undefined,
          attribution: verdict === 'undebugged' ? (attribution as DebugAttribution) : undefined,
          attributionNote:
            verdict === 'undebugged' ? attributionNote.trim() || undefined : undefined,
        },
      });
      onConfirmed(res, target);
      close();
    } catch (error) {
      toast.error(
        (error as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? '确认失败',
      );
    }
  };

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>调试确认</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {target?.bookingDate} {target?.slotName} · {target?.streamerNickname}
            （运营 {target?.operatorName}）
          </p>

          <div className="space-y-1.5">
            <Label>本次结果</Label>
            <div className="flex flex-wrap gap-2">
              {(['normal', 'late', 'undebugged'] as DebugVerdict[]).map((item) => (
                <Button
                  key={item}
                  type="button"
                  size="sm"
                  variant={verdict === item ? 'default' : 'outline'}
                  onClick={() => setVerdict(item)}
                >
                  {DEBUG_VERDICT_LABELS[item]}
                </Button>
              ))}
            </div>
          </div>

          {verdict === 'normal' && (
            <div className="space-y-1.5">
              <Label htmlFor="onsite-image">现场图片（必填）</Label>
              <Input
                id="onsite-image"
                type="file"
                accept="image/*"
                disabled={onsiteUpload.uploading}
                onChange={(e) => onsiteUpload.pick(e.target.files?.[0])}
              />
              {onsiteUpload.uploading && (
                <p className="text-xs text-muted-foreground">上传中…</p>
              )}
              {onsiteImage && (
                <Image
                  src={onsiteImage}
                  alt="现场图片"
                  className="max-h-40 rounded-md border border-border object-contain"
                />
              )}
            </div>
          )}

          {verdict === 'late' && (
            <div className="space-y-1.5">
              <Label htmlFor="late-minutes">迟到分钟数（选填，仅留痕）</Label>
              <Input
                id="late-minutes"
                type="number"
                min={0}
                max={1440}
                value={lateMinutes}
                onChange={(e) => setLateMinutes(e.target.value)}
                placeholder="例如 20"
              />
              <p className="text-xs text-muted-foreground">
                迟到超过 15 分钟但最终完成调试的，同样不计爽约，仅作留痕。
              </p>
            </div>
          )}

          {verdict === 'undebugged' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>责任归属（必选）</Label>
                <div className="flex flex-wrap gap-2">
                  {DEBUG_ATTRIBUTIONS.map((item) => (
                    <Button
                      key={item}
                      type="button"
                      size="sm"
                      variant={attribution === item ? 'default' : 'outline'}
                      onClick={() => setAttribution(item)}
                    >
                      {DEBUG_ATTRIBUTION_LABELS[item]}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="attribution-note">
                  说明
                  {attribution === 'other' ? '（必填）' : '（选填）'}
                </Label>
                <Textarea
                  id="attribution-note"
                  rows={2}
                  value={attributionNote}
                  onChange={(e) => setAttributionNote(e.target.value)}
                  placeholder={
                    attribution === 'other'
                      ? '请说明具体情况，供管理员裁定'
                      : '可补充说明（选填）'
                  }
                />
              </div>
              <p className="text-xs text-muted-foreground">
                归属「主播未到场」计 1 次爽约；「调试师未到场」「不可抗力」不计爽约、转待补约；
                「其他」默认不计，待管理员裁定。
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            取消
          </Button>
          <Button
            type="button"
            disabled={onsiteUpload.uploading || confirm.isPending}
            onClick={submit}
          >
            {confirm.isPending ? '提交中…' : '提交确认'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default DebugConfirmDialog;

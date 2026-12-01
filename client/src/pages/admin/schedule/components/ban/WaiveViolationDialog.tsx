import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Image } from '@client/src/components/ui/image';
import { useImageUpload } from '@/hooks/use-image-upload';

export interface WaiveViolationTarget {
  domain: 'live' | 'makeup';
  /** 待豁免场次（行级入口固定 1 条；保留数组形态以便将来批量复用） */
  items: Array<{ bookingId: string; label: string }>;
}

/**
 * 单场违约豁免对话框（#5）：从封禁列表的**违规明细行**直接发起，无需先走「解除封禁」。
 * 原因必填（「解除的时候标明解除的原因」），聊天记录图选填；提交走两域的 waive 端点
 * （`POST /api/admin/makeup-attendance/waive` / `POST /api/live-attendance/waive`）。
 */
export const WaiveViolationDialog: React.FC<{
  target: WaiveViolationTarget | null;
  pending: boolean;
  onClose: () => void;
  onSubmit: (input: {
    bookingIds: string[];
    reason: string;
    imageUrl?: string;
  }) => Promise<void>;
}> = ({ target, pending, onClose, onSubmit }) => {
  const [reason, setReason] = useState('');
  // 目标是"本次被豁免的场次集合"：换一批场次时，上一批的证据图不会跟过来
  const upload = useImageUpload({
    targetId: target ? target.items.map((item) => item.bookingId).join('|') : null,
    errorMessage: '聊天记录图上传失败',
  });
  const image = upload.url;

  useEffect(() => {
    if (target) setReason('');
  }, [target]);

  const close = () => {
    if (!pending) onClose();
  };

  return (
    <Dialog
      open={!!target}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>豁免违约记录</DialogTitle>
          <DialogDescription className="text-xs">
            被豁免的场次不计入封禁累计，违约记录仍保留；折算分低于门槛时封禁将自动解除。
          </DialogDescription>
        </DialogHeader>

        {target ? (
          <div className="space-y-3">
            <div className="space-y-0.5 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
              {target.items.map((it) => (
                <div key={it.bookingId} className="font-medium text-foreground">
                  {it.label}
                </div>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">
                豁免原因 <span className="text-destructive">*</span>
              </Label>
              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="例如：当场系误判，聊天记录已核实"
                className="text-xs min-h-16"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">聊天记录图（选填）</Label>
              <Input
                type="file"
                accept="image/*"
                disabled={upload.uploading}
                onChange={(e) => upload.pick(e.target.files?.[0])}
                className="text-xs h-8"
              />
              {upload.uploading ? (
                <p className="text-xs text-muted-foreground">上传中…</p>
              ) : null}
              {image ? (
                <Image
                  src={image}
                  alt="聊天记录图"
                  className="max-h-32 rounded-md border border-border object-contain"
                />
              ) : null}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={pending}>
            取消
          </Button>
          <Button
            disabled={
              pending ||
              upload.pendingCount > 0 ||
              !reason.trim() ||
              (target?.items.length ?? 0) === 0
            }
            onClick={() => {
              if (!target) return;
              void onSubmit({
                bookingIds: target.items.map((i) => i.bookingId),
                reason: reason.trim(),
                imageUrl: image || undefined,
              });
            }}
          >
            {pending ? <Loader2 className="size-4 mr-1 animate-spin" /> : null}
            确认豁免
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default WaiveViolationDialog;

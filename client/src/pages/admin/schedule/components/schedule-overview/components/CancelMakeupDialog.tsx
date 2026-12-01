import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ScheduleCell } from '@shared/admin-schedule';

interface CancelMakeupDialogProps {
  cancelMakeupTarget: ScheduleCell | null;
  cancelMakeupReason: string;
  cancelingMakeup: boolean;
  onReasonChange: (v: string) => void;
  onClose: () => void;
  onCancel: () => void;
}

/** 管理员强制取消化妆预约确认弹窗 */
export function CancelMakeupDialog({
  cancelMakeupTarget,
  cancelMakeupReason,
  cancelingMakeup,
  onReasonChange,
  onClose,
  onCancel,
}: CancelMakeupDialogProps) {
  return (
    <Dialog open={!!cancelMakeupTarget} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>确认取消该化妆预约？</DialogTitle>
          <DialogDescription>
            将该预约标记为取消，档位随即释放可重新预约。此操作不可撤销。
          </DialogDescription>
        </DialogHeader>
        {cancelMakeupTarget && (
          <div className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
            {cancelMakeupTarget.streamerNickname}
            {cancelMakeupTarget.associatedStreamer
              ? ` · ${cancelMakeupTarget.associatedStreamer}`
              : ''}
          </div>
        )}
        <div className="space-y-2">
          <Label>取消原因</Label>
          <Input
            value={cancelMakeupReason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder="请填写取消原因"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            再想想
          </Button>
          <Button
            variant="destructive"
            onClick={onCancel}
            disabled={cancelingMakeup || !cancelMakeupReason.trim()}
          >
            {cancelingMakeup ? <Loader2 className="size-4 mr-1 animate-spin" /> : null}
            确认取消
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

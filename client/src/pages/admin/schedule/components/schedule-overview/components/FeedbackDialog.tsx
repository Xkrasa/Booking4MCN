import React from 'react';
import {
  Loader2,
  ImagePlus,
  Camera,
  Brush,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Image } from '@client/src/components/ui/image';
import { cn } from '@/lib/utils';
import type { ScheduleCell } from '@shared/admin-schedule';
import type { UseImageUploadResult } from '@/hooks/use-image-upload';

export interface FeedbackDialogProps {
  feedbackTarget: ScheduleCell | null;
  feedbackSaving: boolean;
  isAdmin: boolean;
  isMakeupArtistUser: boolean;
  makeupImageUpload: UseImageUploadResult;
  onscreenImageUpload: UseImageUploadResult;
  onSetFeedbackTarget: React.Dispatch<React.SetStateAction<ScheduleCell | null>>;
  onClose: () => void;
  onSave: () => void;
}

export const FeedbackDialog: React.FC<FeedbackDialogProps> = ({
  feedbackTarget,
  feedbackSaving,
  isAdmin,
  isMakeupArtistUser,
  makeupImageUpload,
  onscreenImageUpload,
  onSetFeedbackTarget,
  onClose,
  onSave,
}) => {
  const canEditAttendance: boolean = isAdmin || isMakeupArtistUser;

  return (
    <Dialog
      open={!!feedbackTarget}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>妆造 & 上镜反馈</DialogTitle>
          <DialogDescription>
            包含化妆师妆造图与运营上镜效果图，双向记录妆容呈现质量
          </DialogDescription>
        </DialogHeader>
        {feedbackTarget && (
          <div className="space-y-4 py-2">
            <div className="flex items-center justify-between p-2.5 rounded-lg bg-muted/40 border text-xs">
              <span className="text-muted-foreground">当前妆造</span>
              <span className="font-semibold text-foreground">
                {feedbackTarget.streamerNickname} · {feedbackTarget.associatedStreamer ?? '未关联主播'}
              </span>
            </div>

            <div className="space-y-2 p-3 rounded-lg border bg-card">
              <div className="flex items-center justify-between">
                <Label className="flex items-center gap-1.5 font-semibold text-xs text-foreground">
                  <Brush className="size-3.5 text-primary" />
                  妆造效果图（化妆师上传）
                </Label>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs px-2"
                  disabled={makeupImageUpload.pendingCount > 0}
                >
                  <label className="cursor-pointer flex items-center gap-1">
                    <ImagePlus className="size-3.5" />
                    {makeupImageUpload.pendingCount > 0
                      ? '上传中…'
                      : makeupImageUpload.url
                        ? '更换图片'
                        : '上传图片'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => makeupImageUpload.pick(e.target.files?.[0])}
                    />
                  </label>
                </Button>
              </div>
              <div className="mt-2">
                {makeupImageUpload.url ? (
                  <Image
                    src={makeupImageUpload.url}
                    alt="妆造图"
                    className="w-full max-h-48 rounded-md object-contain bg-black/5 border"
                  />
                ) : (
                  <div className="h-20 rounded-md border border-dashed flex flex-col items-center justify-center text-xs text-muted-foreground bg-muted/20">
                    <Brush className="size-4 mb-1 text-muted-foreground/60" />
                    暂无妆造效果图
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2 p-3 rounded-lg border bg-card">
              <div className="flex items-center justify-between">
                <Label className="flex items-center gap-1.5 font-semibold text-xs text-foreground">
                  <Camera className="size-3.5 text-primary" />
                  上镜效果图（运营上传）
                </Label>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs px-2"
                  disabled={onscreenImageUpload.pendingCount > 0 || isMakeupArtistUser}
                >
                  <label className="cursor-pointer flex items-center gap-1">
                    <ImagePlus className="size-3.5" />
                    {onscreenImageUpload.pendingCount > 0
                      ? '上传中…'
                      : onscreenImageUpload.url
                        ? '更换图片'
                        : '上传图片'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => onscreenImageUpload.pick(e.target.files?.[0])}
                    />
                  </label>
                </Button>
              </div>
              <div className="mt-2">
                {onscreenImageUpload.url ? (
                  <Image
                    src={onscreenImageUpload.url}
                    alt="上镜图"
                    className="w-full max-h-48 rounded-md object-contain bg-black/5 border"
                  />
                ) : (
                  <div className="h-20 rounded-md border border-dashed flex flex-col items-center justify-center text-xs text-muted-foreground bg-muted/20">
                    <Camera className="size-4 mb-1 text-muted-foreground/60" />
                    暂无上镜效果图
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2 p-3 rounded-lg border bg-card">
              <Label className="font-semibold text-xs text-foreground flex items-center justify-between">
                <span>
                  主播到岗考勤情况{' '}
                  {!canEditAttendance && (
                    <span className="text-muted-foreground font-normal">（仅管理员与妆造师可修改）</span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground font-normal">
                  迟到≤15分记迟到；&gt;15分记违约
                </span>
              </Label>
              <div className="grid grid-cols-3 gap-2 mt-1.5">
                <button
                  type="button"
                  disabled={!canEditAttendance}
                  onClick={() => {
                    if (!canEditAttendance) return;
                    onSetFeedbackTarget((prev) =>
                      prev ? { ...prev, attendanceStatus: 'on_time' } : prev,
                    );
                  }}
                  className={cn(
                    'p-2 rounded-md border text-xs font-semibold flex flex-col items-center justify-center gap-1 transition-colors duration-150',
                    !canEditAttendance && 'opacity-60 cursor-not-allowed',
                    feedbackTarget.attendanceStatus === 'on_time'
                      ? 'bg-tone-ok-50 border-tone-ok-500 text-tone-ok-950 ring-1 ring-tone-ok-500'
                      : 'bg-muted/30 border-border hover:bg-muted/60 text-muted-foreground',
                  )}
                >
                  <span>准时到岗</span>
                  <span className="text-xs font-normal opacity-80">按时化完开播</span>
                </button>

                <button
                  type="button"
                  disabled={!canEditAttendance}
                  onClick={() => {
                    if (!canEditAttendance) return;
                    onSetFeedbackTarget((prev) =>
                      prev ? { ...prev, attendanceStatus: 'late' } : prev,
                    );
                  }}
                  className={cn(
                    'p-2 rounded-md border text-xs font-semibold flex flex-col items-center justify-center gap-1 transition-colors duration-150',
                    !canEditAttendance && 'opacity-60 cursor-not-allowed',
                    feedbackTarget.attendanceStatus === 'late'
                      ? 'bg-tone-attention-50 border-tone-attention-500 text-tone-attention-950 ring-1 ring-tone-attention-500'
                      : 'bg-muted/30 border-border hover:bg-muted/60 text-muted-foreground',
                  )}
                >
                  <span>迟到</span>
                  <span className="text-xs font-normal opacity-80">迟到 15 分钟内</span>
                </button>

                <button
                  type="button"
                  disabled={!canEditAttendance}
                  onClick={() => {
                    if (!canEditAttendance) return;
                    onSetFeedbackTarget((prev) =>
                      prev ? { ...prev, attendanceStatus: 'absent' } : prev,
                    );
                  }}
                  className={cn(
                    'p-2 rounded-md border text-xs font-semibold flex flex-col items-center justify-center gap-1 transition-colors duration-150',
                    !canEditAttendance && 'opacity-60 cursor-not-allowed',
                    feedbackTarget.attendanceStatus === 'absent'
                      ? 'bg-tone-breach-50 border-tone-breach-500 text-tone-breach-950 ring-1 ring-tone-breach-500'
                      : 'bg-muted/30 border-border hover:bg-muted/60 text-muted-foreground',
                  )}
                >
                  <span>严重迟到/违约</span>
                  <span className="text-xs font-normal opacity-80">迟到 &gt; 15 分钟</span>
                </button>
              </div>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={feedbackSaving}
          >
            关闭
          </Button>
          <Button
            onClick={onSave}
            disabled={
              feedbackSaving ||
              !feedbackTarget ||
              makeupImageUpload.pendingCount > 0 ||
              onscreenImageUpload.pendingCount > 0
            }
          >
            {feedbackSaving ? (
              <>
                <Loader2 className="size-4 mr-1 animate-spin" />
                保存中…
              </>
            ) : makeupImageUpload.pendingCount > 0 ||
              onscreenImageUpload.pendingCount > 0 ? (
              '等待图片上传完成'
            ) : (
              '保存反馈'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

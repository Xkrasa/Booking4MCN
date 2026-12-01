import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { logger } from '@/lib/logger';
import { extractApiErrorMessage } from '@/lib/api-error';
import { useImageUpload } from '@/hooks/use-image-upload';
import type { ScheduleCell } from '@shared/admin-schedule';
import {
  deriveInitialFeedbackAttendance,
  submitScheduleFeedback,
} from './feedback-dialog-helpers';

export interface UseFeedbackDialogParams {
  refreshWeekly: () => Promise<void>;
  type: 'streamer' | 'makeup' | 'debug';
  isAdmin: boolean;
  isMakeupArtistUser: boolean;
}

/** 排班总览：反馈图与到岗考勤弹窗状态机（独立绑定双图上传会话） */
export function useFeedbackDialog({
  refreshWeekly,
  type,
  isAdmin,
  isMakeupArtistUser,
}: UseFeedbackDialogParams) {
  const [target, setTarget] = useState<ScheduleCell | null>(null);
  const [saving, setSaving] = useState(false);

  const bookingId = target?.bookingId ?? null;
  const makeupImageUpload = useImageUpload({
    targetId: bookingId,
    initialUrl: target?.makeupEffectImage,
    errorMessage: '妆造效果图上传失败',
  });
  const onscreenImageUpload = useImageUpload({
    targetId: bookingId,
    initialUrl: target?.onscreenImage,
    errorMessage: '上镜效果图上传失败',
  });

  const open = useCallback((cell: ScheduleCell) => {
    setTarget({
      ...cell,
      attendanceStatus: deriveInitialFeedbackAttendance(cell),
    });
  }, []);

  const close = useCallback(() => setTarget(null), []);

  const save = async () => {
    if (!target?.bookingId) return;
    if (makeupImageUpload.pendingCount > 0 || onscreenImageUpload.pendingCount > 0) {
      toast.error('图片还在上传，请等上传结束后再保存');
      return;
    }
    setSaving(true);
    try {
      const outcome = await submitScheduleFeedback({
        type,
        bookingId: target.bookingId,
        isAdmin,
        isMakeupArtistUser,
        makeupImage: makeupImageUpload.url || undefined,
        onscreenImage: onscreenImageUpload.url || undefined,
        attendanceStatus: target.attendanceStatus,
      });
      if (outcome.kind === 'info') {
        toast.info(outcome.message);
      } else {
        toast.success(outcome.message);
      }
      setTarget(null);
      await refreshWeekly();
    } catch (error) {
      logger.error('保存反馈失败', error);
      toast.error(extractApiErrorMessage(error, '保存反馈失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  return {
    target,
    setTarget,
    saving,
    makeupImageUpload,
    onscreenImageUpload,
    open,
    close,
    save,
  };
}

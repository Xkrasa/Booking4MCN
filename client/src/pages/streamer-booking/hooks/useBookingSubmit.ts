import { useRef } from 'react';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { createLiveBooking } from '@/api/live-booking';
import { useCreateLiveBooking } from '@/api/booking-queries';
import { useBookingSubmission } from '@/hooks/use-booking-submission';
import { MAINTENANCE_TYPE_LABELS, type MaintenanceBlock } from '@shared/room-maintenance';
import type { BookingType } from '@shared/api.interface';
import type { CreateBatchLiveBookingBody } from '@shared/live-booking';
import type { CreateCombinedBookingBody } from '@shared/combined-booking';

interface UseBookingSubmitParams {
  roomId: string;
  dates: Date[];
  intervals: { startHour: number; endHour: number }[];
  nickname: string;
  sphId: string;
  operator: string;
  currentUserName: string;
  bookingType: BookingType;
  /** 单日期单时段 + 开启联动 -> 走原子联动接口 */
  useCombinedSubmit: boolean;
  makeupRoomId: string;
  makeupSlotIndex: number;
  artistName: string;
  /** 单日期时的预约日期（YYYY-MM-DD） */
  pairDate: string;
  slotMaintenance: (slotIndex: number) => MaintenanceBlock | undefined;
  /** 设置已成功加载且明确允许妆造，才允许提交联动。 */
  canSubmitCombined: boolean;
  resetAfterSubmit: () => void;
}

type LiveSubmitPayload = CreateCombinedBookingBody | CreateBatchLiveBookingBody;

/** 提交预约：联动走原子接口，其余走批量接口，统一 toast 反馈 */
export function useBookingSubmit(params: UseBookingSubmitParams) {
  const createBookingMutation = useCreateLiveBooking();
  const forceLiveOnlyRef = useRef(false);

  const submission = useBookingSubmission({
    domain: 'live',
    prepareSubmit: (): LiveSubmitPayload | null => {
      const forceLiveOnly = forceLiveOnlyRef.current;
      forceLiveOnlyRef.current = false;
      const {
        roomId,
        dates,
        intervals,
        nickname,
        sphId,
        operator,
        currentUserName,
        bookingType,
        useCombinedSubmit,
        makeupRoomId,
        makeupSlotIndex,
        artistName,
        pairDate,
        slotMaintenance,
        canSubmitCombined,
      } = params;

      if (intervals.length === 0 || !roomId || dates.length === 0) return null;

      // 单日期单时段 + 开启联动 -> 原子联动预约（直播与妆造同一事务）
      if (useCombinedSubmit && !forceLiveOnly) {
        if (!canSubmitCombined) {
          toast.error('妆造预约已关闭或系统设置未加载，请仅提交直播预约');
          return null;
        }
        if (!makeupRoomId || !makeupSlotIndex || !artistName.trim()) {
          toast.error('请先完成妆造联动配置（化妆间 / 档位 / 妆造师）');
          return null;
        }
        const slotMnt = slotMaintenance(makeupSlotIndex);
        if (slotMnt) {
          toast.error(
            `第${makeupSlotIndex}档与维保重叠（${MAINTENANCE_TYPE_LABELS[slotMnt.maintenanceType]}），请更换档位`,
          );
          return null;
        }
        return {
          roomId,
          bookingDate: pairDate,
          startHour: intervals[0].startHour,
          endHour: intervals[0].endHour,
          streamerNickname: nickname.trim(),
          streamerSphId: sphId.trim() || (bookingType === 'trial' ? 'TRIAL' : ''),
          operatorName: operator.trim() || currentUserName || '运营',
          bookingType,
          needMakeup: true,
          makeupConfig: {
            makeupRoomId,
            slotIndex: makeupSlotIndex,
            artistName: artistName.trim(),
          },
        };
      }

      // 批量 / 多时段 / 不联动 -> 原批量接口
      return {
        roomId,
        bookingDates: dates.map((d) => dayjs(d).format('YYYY-MM-DD')),
        startHour: intervals[0].startHour,
        endHour: intervals[0].endHour,
        timeSlots: intervals,
        streamerNickname: nickname.trim(),
        streamerSphId: sphId.trim() || (bookingType === 'trial' ? 'TRIAL' : ''),
        operatorName: operator.trim() || currentUserName || '运营',
        bookingType,
      };
    },
    submit: (payload) => createBookingMutation.mutateAsync(payload),
    onSubmitSuccess: (res) => {
      if ('message' in res) {
        notifyActionSuccess(res.message, '预约已提交', { id: 'live-submit' });
        params.resetAfterSubmit();
        return;
      }
      if (!('success' in res)) return;
      if (res.success > 0) {
        toast.success(
          `预约成功 ${res.success} 项${res.skipped > 0 ? `，${res.skipped} 项跳过` : ''}`,
        );
      } else {
        const firstReason = res.skippedDates?.[0]?.reason;
        toast.error(
          firstReason
            ? `没有预约成功：${firstReason}`
            : '没有预约成功，所选日期时段均冲突',
        );
      }
      if (res.skippedDates?.length) {
        const details = res.skippedDates
          .slice(0, 3)
          .map((s) => (s.reason ? `${s.bookingDate}（${s.reason}）` : s.bookingDate))
          .join('；');
        const suffix = res.skippedDates.length > 3 ? ` 等共 ${res.skippedDates.length} 项` : '';
        toast.warning(`跳过明细：${details}${suffix}`);
      }
      params.resetAfterSubmit();
    },
    /**
     * 以运营身份预演（管理员专用）：按「首个日期 + 首个时段」走单约接口 dry-run，
     * 后端按普通运营跑完整校验链但不落库，用于检查运营提交会被哪一步拦住。
     * 批量与联动路径没有预演能力（接口不支持），联动场景只预演直播部分。
     */
    preparePreview: () => {
      const {
        roomId,
        dates,
        intervals,
        nickname,
        sphId,
        operator,
        currentUserName,
        bookingType,
      } = params;

      if (intervals.length === 0 || !roomId || dates.length === 0) {
        toast.error('请先选择日期与时段');
        return null;
      }
      if (!nickname.trim()) {
        toast.error('请先填写主播昵称');
        return null;
      }

      return {
        roomId,
        bookingDate: dayjs(dates[0]).format('YYYY-MM-DD'),
        startHour: intervals[0].startHour,
        endHour: intervals[0].endHour,
        streamerNickname: nickname.trim(),
        streamerSphId: sphId.trim() || (bookingType === 'trial' ? 'TRIAL' : ''),
        operatorName: operator.trim() || currentUserName || '运营',
        bookingType,
        preview: true as const,
      };
    },
    preview: (body) => createLiveBooking(body),
  });

  const handleSubmit = () => {
    forceLiveOnlyRef.current = false;
    submission.handleSubmit();
  };

  const handleQuickSubmitLiveOnly = () => {
    forceLiveOnlyRef.current = true;
    submission.handleSubmit();
  };

  return {
    ...submission,
    handleSubmit,
    handleQuickSubmitLiveOnly,
  };
}

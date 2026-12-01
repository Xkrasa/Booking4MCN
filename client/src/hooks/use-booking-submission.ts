import { useRef, useState, type ReactNode } from 'react';
import {
  useBookingRulesReminder,
  type RulesDomain,
} from '@/components/booking-rules-reminder';
import {
  executeBookingPreviewFlow,
  executeBookingSubmitFlow,
  runWithBusyGuard,
} from './booking-submission-helpers';

export interface UseBookingSubmissionOptions<
  TSubmitPayload,
  TSubmitResult,
  TPreviewPayload = TSubmitPayload,
  TPreviewResult extends { message: string } = { message: string },
> {
  domain: RulesDomain;
  /** 真实提交前置校验与请求体组装；返回 `null` 时中止提交，不弹规则确认弹窗 */
  prepareSubmit: () => Promise<TSubmitPayload | null> | TSubmitPayload | null;
  submit: (payload: TSubmitPayload) => Promise<TSubmitResult>;
  onSubmitSuccess: (result: TSubmitResult) => Promise<void> | void;
  errorFallbackMessage?: string;
  /** 管理员「以运营身份预演」前置校验与请求体组装；返回 `null` 时中止预演 */
  preparePreview: () => Promise<TPreviewPayload | null> | TPreviewPayload | null;
  preview: (payload: TPreviewPayload) => Promise<TPreviewResult>;
}

export interface UseBookingSubmissionResult {
  submitting: boolean;
  previewing: boolean;
  handleSubmit: () => void;
  handlePreview: () => void;
  rulesDialog: ReactNode;
}

/** 预约提交 / 管理员预演的共享状态机（同步 `busyRef` 在首个 await 前防重入） */
export function useBookingSubmission<
  TSubmitPayload,
  TSubmitResult,
  TPreviewPayload = TSubmitPayload,
  TPreviewResult extends { message: string } = { message: string },
>(
  options: UseBookingSubmissionOptions<
    TSubmitPayload,
    TSubmitResult,
    TPreviewPayload,
    TPreviewResult
  >,
): UseBookingSubmissionResult {
  const [submitting, setSubmitting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const busyRef = useRef(false);
  const rulesReminder = useBookingRulesReminder(options.domain);

  const handleSubmit = () => {
    void runWithBusyGuard(busyRef, () =>
      executeBookingSubmitFlow({
        prepareSubmit: options.prepareSubmit,
        confirmRules: () => rulesReminder.confirm(),
        submit: options.submit,
        onSubmitSuccess: options.onSubmitSuccess,
        setSubmitting,
        errorFallbackMessage: options.errorFallbackMessage,
      }),
    );
  };

  const handlePreview = () => {
    void runWithBusyGuard(busyRef, () =>
      executeBookingPreviewFlow({
        preparePreview: options.preparePreview,
        preview: options.preview,
        setPreviewing,
      }),
    );
  };

  return {
    submitting,
    previewing,
    handleSubmit,
    handlePreview,
    rulesDialog: rulesReminder.dialog,
  };
}

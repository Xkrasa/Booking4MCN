import type { MutableRefObject } from 'react';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';

export async function runWithBusyGuard(
  busyRef: MutableRefObject<boolean>,
  task: () => Promise<void>,
): Promise<void> {
  if (busyRef.current) return;
  busyRef.current = true;
  try {
    await task();
  } finally {
    busyRef.current = false;
  }
}

export async function executeBookingSubmitFlow<TPayload, TResult>(params: {
  prepareSubmit: () => Promise<TPayload | null> | TPayload | null;
  confirmRules: () => Promise<boolean>;
  submit: (payload: TPayload) => Promise<TResult>;
  onSubmitSuccess: (result: TResult) => Promise<void> | void;
  setSubmitting: (next: boolean) => void;
  errorFallbackMessage?: string;
}): Promise<void> {
  const payload = await params.prepareSubmit();
  if (payload === null) return;
  if (!(await params.confirmRules())) return;

  params.setSubmitting(true);
  try {
    const result = await params.submit(payload);
    await params.onSubmitSuccess(result);
  } catch (err: unknown) {
    toast.error(
      extractApiErrorMessage(err, params.errorFallbackMessage ?? '预约失败'),
    );
  } finally {
    params.setSubmitting(false);
  }
}

export async function executeBookingPreviewFlow<
  TPayload,
  TResult extends { message: string },
>(params: {
  preparePreview: () => Promise<TPayload | null> | TPayload | null;
  preview: (payload: TPayload) => Promise<TResult>;
  setPreviewing: (next: boolean) => void;
}): Promise<void> {
  const payload = await params.preparePreview();
  if (payload === null) return;

  params.setPreviewing(true);
  try {
    const res = await params.preview(payload);
    notifyActionSuccess(res.message, '预演校验通过', { id: 'booking-preview' });
  } catch (err: unknown) {
    toast.error(`以运营身份会被拦：${extractApiErrorMessage(err, '未知原因')}`);
  } finally {
    params.setPreviewing(false);
  }
}

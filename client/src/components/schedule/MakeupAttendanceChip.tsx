import { FieldChip, type FieldChipFamily } from '@/components/business-ui/field-chip';
import {
  MAKEUP_ATTENDANCE_STATUS_LABELS,
  type MakeupAttendanceStatus,
} from '@shared/makeup-booking';

const ATTENDANCE_FAMILY: Record<MakeupAttendanceStatus, FieldChipFamily> = {
  on_time: 'ok',
  late: 'attention',
  absent: 'breach',
  breach: 'breach',
};

/** 妆造考勤状态三档制徽标，统一复用 FieldChip */
export function MakeupAttendanceChip({
  status,
  className,
}: {
  status: MakeupAttendanceStatus | string | null | undefined;
  className?: string;
}) {
  if (!status || !(status in MAKEUP_ATTENDANCE_STATUS_LABELS)) {
    return null;
  }
  const typed = status as MakeupAttendanceStatus;
  return (
    <FieldChip family={ATTENDANCE_FAMILY[typed]} className={className}>
      {MAKEUP_ATTENDANCE_STATUS_LABELS[typed].label}
    </FieldChip>
  );
}

import { Image } from '@client/src/components/ui/image';
import { resolveAvatarDisplay } from '@shared/avatar-display';
import { cn } from '@/lib/utils';

interface UserAvatarThumbProps {
  src?: string | null;
  name: string;
  className?: string;
}

/**
 * 顶栏/卡片小头像：有有效 URL 时渲染图片，缺失或空串时渲染姓名首字圆标，
 * 彻底消除 `<img src="">` 破图与 React 空 src 告警。
 */
export function UserAvatarThumb({ src, name, className }: UserAvatarThumbProps) {
  const display = resolveAvatarDisplay(src, name);

  if (display.kind === 'image') {
    return (
      <Image
        src={display.src}
        alt={name}
        loading="eager"
        className={cn('size-7 rounded-full object-cover border border-border', className)}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-semibold text-foreground select-none',
        className,
      )}
    >
      {display.initial}
    </span>
  );
}

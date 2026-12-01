import type { FC } from 'react';
import { Brush, Camera } from 'lucide-react';
import { Image } from '@client/src/components/ui/image';
import { cn } from '@/lib/utils';
import type { ScheduleCell } from '@shared/admin-schedule';

export interface MakeupFeedbackPhotoTilesProps {
  cell: ScheduleCell;
  onOpenFeedback: (cell: ScheduleCell) => void;
}

/** 桌面端妆造卡片双角色图片反馈槽位（妆造图 / 上镜图，网格与看板共用） */
export const MakeupFeedbackPhotoTiles: FC<MakeupFeedbackPhotoTilesProps> = ({
  cell,
  onOpenFeedback,
}) => {
  return (
    <div className="grid grid-cols-2 gap-1.5 text-center">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenFeedback(cell);
        }}
        className={cn(
          'flex flex-col items-center justify-center px-1 py-1.5 rounded cursor-pointer transition-colors',
          cell.makeupEffectImage
            ? 'bg-card/80 hover:bg-card'
            : 'border border-dashed border-border/80 hover:border-primary/50 hover:bg-card/60',
        )}
        title="点击上传/查看化妆师妆造图"
      >
        <span className="text-xs whitespace-nowrap text-muted-foreground mb-0.5 flex items-center gap-0.5">
          <Brush className="size-2.5 shrink-0 text-primary" />
          妆造图
        </span>
        {cell.makeupEffectImage ? (
          <Image
            src={cell.makeupEffectImage}
            alt="妆造图"
            className="size-7 rounded object-cover border border-border"
          />
        ) : (
          <span className="text-xs font-medium text-primary hover:underline whitespace-nowrap">
            + 上传
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenFeedback(cell);
        }}
        className={cn(
          'flex flex-col items-center justify-center px-1 py-1.5 rounded cursor-pointer transition-colors',
          cell.onscreenImage
            ? 'bg-card/80 hover:bg-card'
            : 'border border-dashed border-border/80 hover:border-primary/50 hover:bg-card/60',
        )}
        title="点击上传/查看运营上镜图"
      >
        <span className="text-xs whitespace-nowrap text-muted-foreground mb-0.5 flex items-center gap-0.5">
          <Camera className="size-2.5 shrink-0 text-primary" />
          上镜图
        </span>
        {cell.onscreenImage ? (
          <Image
            src={cell.onscreenImage}
            alt="上镜图"
            className="size-7 rounded object-cover border border-border"
          />
        ) : (
          <span className="text-xs font-medium text-primary hover:underline whitespace-nowrap">
            + 上传
          </span>
        )}
      </button>
    </div>
  );
};

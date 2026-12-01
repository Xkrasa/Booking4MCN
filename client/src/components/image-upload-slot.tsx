import { useRef, type ClipboardEvent } from 'react';
import { ImagePlus, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Image } from '@/components/ui/image';
import { cn } from '@/lib/utils';

interface ImageUploadSlotProps {
  /** 与外部 <Label htmlFor={id}> 绑定的交互元素 id */
  id: string;
  value: string;
  uploading: boolean;
  onPickFile: (file: File | undefined) => void;
  previewAlt: string;
  helperText?: string;
  className?: string;
}

function extractClipboardImage(e: ClipboardEvent<HTMLElement>): File | undefined {
  const items = e.clipboardData?.items;
  if (!items) return undefined;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item && item.type.startsWith('image/')) {
      return item.getAsFile() ?? undefined;
    }
  }
  return undefined;
}

/** 紧凑图片上传卡槽：支持点击选图、聚焦 Ctrl+V 粘贴截图与就地缩略图更换 */
export function ImageUploadSlot({
  id,
  value,
  uploading,
  onPickFile,
  previewAlt,
  helperText = '点击选图，或聚焦后 Ctrl+V 粘贴截图',
  className,
}: ImageUploadSlotProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const openPicker = () => {
    if (!uploading) {
      inputRef.current?.click();
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLElement>) => {
    if (uploading) return;
    const file = extractClipboardImage(e);
    if (!file) return;
    e.preventDefault();
    onPickFile(file);
  };

  return (
    <div data-slot="image-upload-slot" className={cn('space-y-1.5', className)}>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        disabled={uploading}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onPickFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {value ? (
        <div
          onPaste={handlePaste}
          className="rounded-md border border-border bg-card p-2.5 space-y-2"
        >
          <div className="overflow-hidden rounded border border-border/60 bg-muted/20 flex items-center justify-center">
            <Image
              src={value}
              alt={previewAlt}
              className="max-h-40 w-auto object-contain"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              聚焦按钮可按 Ctrl+V 粘贴覆盖
            </span>
            <Button
              id={id}
              type="button"
              size="sm"
              variant="outline"
              disabled={uploading}
              onClick={openPicker}
              className="h-7 px-2.5 text-xs"
            >
              {uploading ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {uploading ? '上传中…' : '更换图片'}
            </Button>
          </div>
        </div>
      ) : (
        <button
          id={id}
          type="button"
          disabled={uploading}
          onClick={openPicker}
          onPaste={handlePaste}
          className={cn(
            'w-full rounded-md border border-dashed border-border bg-muted/20 px-3.5 py-3.5',
            'flex items-center gap-3 text-left transition-colors',
            'hover:border-tone-neutral-400 hover:bg-muted/40',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
            'disabled:opacity-60 disabled:cursor-not-allowed',
          )}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground">
            {uploading ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <ImagePlus className="size-4" />
            )}
          </span>
          <span className="min-w-0 space-y-0.5">
            <span className="block text-xs font-medium text-foreground">
              {uploading ? '图片上传中…' : '选择或粘贴图片'}
            </span>
            <span className="block text-xs text-muted-foreground truncate">
              {helperText}
            </span>
          </span>
        </button>
      )}
    </div>
  );
}

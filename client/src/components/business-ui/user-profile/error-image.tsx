import { CircleX } from 'lucide-react';

export function ErrorImage() {
  return (
    <CircleX
      aria-hidden="true"
      className="size-30 text-muted-foreground/40"
      strokeWidth={1.25}
    />
  );
}

'use client';

import { Network, type LucideProps } from 'lucide-react';

import { cn } from '@/lib/utils';

export const IconDepartment = ({ className, ...props }: LucideProps) => {
  return (
    <Network
      aria-hidden="true"
      className={cn(
        'rounded-full border border-tone-external-200 bg-tone-external-50 p-1 text-tone-external-700',
        className,
      )}
      {...props}
    />
  );
};

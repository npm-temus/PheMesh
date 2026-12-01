import { cn } from '@/lib/utils';

const sizeClasses = {
  xs: 'h-4 w-4',
  sm: 'h-5 w-5',
} as const;

export interface LoadingSpinnerProps {
  size: keyof typeof sizeClasses;
  className?: string;
}

/**
 * The spinner inside a busy button or search box. Always decorative: it is hidden from
 * assistive technology, so the busy text beside it, or the box's own live status, is
 * what a screen reader announces.
 */
export function LoadingSpinner({ size, className }: LoadingSpinnerProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn('block animate-spin motion-reduce:animate-none text-foreground', sizeClasses[size], className)}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2" />
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        pathLength="100"
        strokeDasharray="32 68"
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

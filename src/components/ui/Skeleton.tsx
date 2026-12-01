import { ReactNode } from 'react';

export interface SkeletonProps {
  /** Announced to screen readers while the placeholder is shown. */
  label: string;
  /** The grey-box geometry standing in for the real content. */
  children: ReactNode;
  /** Applied to the animated wrapper — usually the page/section container. */
  className?: string;
}

/**
 * Loading placeholder wrapper. Owns the accessibility contract so each skeleton
 * only has to describe its own shape: the live region announces `label`, while
 * the pulsing boxes are hidden from assistive tech and hold still under
 * `prefers-reduced-motion`.
 */
export function Skeleton({ label, children, className = '' }: SkeletonProps) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div
        aria-hidden="true"
        className={`animate-pulse motion-reduce:animate-none ${className}`}
      >
        {children}
      </div>
    </div>
  );
}

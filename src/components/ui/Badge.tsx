import { ReactNode } from 'react';

export interface BadgeProps {
  children: ReactNode;
  variant: 'continuous' | 'categorical' | 'binary' | 'log' | 'domain';
  className?: string;
}

/** The kind label on a search suggestion. Always the small size. */
export function Badge({
  children,
  variant,
  className = '',
}: BadgeProps) {
  const baseStyles = `
    inline-flex items-center justify-center
    border border-border
    font-heading
    whitespace-nowrap
  `;

  const variantStyles = {
    continuous: 'bg-[var(--badge-continuous-bg)] text-[var(--badge-continuous-text)]',
    categorical: 'bg-[var(--badge-categorical-bg)] text-[var(--badge-categorical-text)]',
    binary: 'bg-[var(--badge-binary-bg)] text-[var(--badge-binary-text)]',
    log: 'bg-[var(--badge-log-bg)] text-[var(--badge-log-text)]',
    domain: 'bg-muted text-foreground',
  };

  return (
    <span className={`${baseStyles} px-2 py-0.5 text-xs ${variantStyles[variant]} ${className}`}>
      {children}
    </span>
  );
}

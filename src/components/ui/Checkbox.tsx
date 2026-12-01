'use client';

import { forwardRef, InputHTMLAttributes, useId } from 'react';
import { cn } from '@/lib/utils';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
  description?: string;
}

const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, label, description, id, disabled, 'aria-describedby': ariaDescribedBy, ...props }, ref) => {
    const autoId = useId();
    const checkboxId = id || `checkbox-${autoId}`;
    const descriptionId = description ? `${checkboxId}-desc` : undefined;
    const describedBy = [ariaDescribedBy, descriptionId].filter(Boolean).join(' ') || undefined;

    const control = (
      <label
        htmlFor={checkboxId}
        className={cn(
          'group/cb flex min-w-0 flex-1 items-start gap-2.5 select-none',
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        )}
      >
        <span className="relative mt-[2px] inline-flex h-4 w-4 shrink-0 items-center justify-center">
          <input
            ref={ref}
            type="checkbox"
            id={checkboxId}
            aria-describedby={describedBy}
            className="peer sr-only"
            disabled={disabled}
            {...props}
          />
          <span
            aria-hidden="true"
            className={cn(
              'block h-4 w-4 rounded-[4px] border border-[#b8bec9] bg-white transition-colors duration-150',
              !disabled && 'hover:border-[#584199] group-hover/cb:border-[#584199]',
              'peer-checked:border-[#584199] peer-checked:bg-[#584199]',
              'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-transparent peer-focus-visible:ring-2 peer-focus-visible:ring-[#584199] peer-focus-visible:ring-offset-2 forced-colors:peer-focus-visible:outline-[Highlight]',
              className,
            )}
          />
          <svg
            aria-hidden="true"
            focusable="false"
            className="pointer-events-none absolute h-3 w-3 text-white opacity-0 transition-opacity duration-150 peer-checked:opacity-100"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2.5 6.25L4.75 8.5L9.5 3.5" />
          </svg>
        </span>
        {label && (
          <span className="min-w-0 flex-1 break-normal [overflow-wrap:break-word] text-[13px] leading-snug text-foreground">
            {label}
          </span>
        )}
      </label>
    );

    if (!description) return control;

    return (
      <div className="min-w-0 flex-1">
        {control}
        <p
          id={descriptionId}
          className="mt-0.5 pl-[26px] text-[11.5px] leading-snug tabular-nums text-muted-foreground"
        >
          {description}
        </p>
      </div>
    );
  }
);

Checkbox.displayName = 'Checkbox';

export { Checkbox };

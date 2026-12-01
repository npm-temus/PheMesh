import { forwardRef, ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', type = 'button', children, disabled, ...props }, ref) => {
    const baseStyles =
      'inline-flex items-center justify-center rounded-[6px] font-heading font-semibold border border-[#e2e4e8] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] focus-visible:ring-offset-2 forced-colors:focus-visible:outline-[Highlight]';

    const sizeStyles = {
      sm: 'px-3.5 py-1.5 text-sm',
      md: 'px-5 py-2.5 text-base',
      lg: 'px-7 py-3.5 text-lg',
    };

    const variantStyles = {
      primary: 'bg-white text-foreground shadow-[0_1px_2px_rgba(16,24,40,0.03)]',
      secondary: 'bg-white text-foreground shadow-[0_1px_2px_rgba(16,24,40,0.03)]',
      ghost: 'border-transparent bg-transparent text-foreground',
    };

    const hoverStyles = disabled
      ? 'opacity-50 cursor-not-allowed'
      : {
          primary: 'cursor-pointer hover:border-[#584199] hover:bg-[#584199] hover:text-white',
          secondary: 'cursor-pointer hover:border-[#584199] hover:bg-[#584199] hover:text-white',
          ghost: 'cursor-pointer hover:bg-[#f1edf8] hover:text-[#584199]',
        }[variant];

    return (
      <button
        ref={ref}
        type={type}
        className={cn(baseStyles, sizeStyles[size], variantStyles[variant], hoverStyles, className)}
        disabled={disabled}
        {...props}
      >
        {children}
      </button>
    );
  }
);

Button.displayName = 'Button';

export { Button };

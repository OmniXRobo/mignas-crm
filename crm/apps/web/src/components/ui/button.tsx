import type { ButtonHTMLAttributes } from 'react';
import { cn } from './cn';
import { Spinner } from './spinner';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-primary-fg hover:brightness-90',
  secondary: 'bg-surface2 text-text border border-line hover:bg-line',
  ghost: 'text-text hover:bg-surface2',
  danger: 'bg-danger text-danger-fg hover:brightness-90',
};

const base = (variant: Variant, size: 'sm' | 'md') =>
  cn(
    'inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition',
    size === 'sm' ? 'h-8 px-3 text-sm' : 'h-10 px-4 text-sm',
    VARIANTS[variant],
  );

/** A link that looks like a button (downloads). */
export const buttonClass = (variant: Variant = 'primary', size: 'sm' | 'md' = 'md'): string =>
  base(variant, size);

export function Button({
  variant = 'primary',
  size = 'md',
  busy = false,
  className,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: 'sm' | 'md';
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn(
        base(variant, size),
        'disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
}

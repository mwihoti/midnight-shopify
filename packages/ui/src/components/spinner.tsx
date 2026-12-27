import { forwardRef, type ComponentPropsWithoutRef } from 'react';

import { cn } from '../lib/cn.js';

export interface SpinnerProps extends Omit<ComponentPropsWithoutRef<'span'>, 'children'> {
  /**
   * Accessible label announced by screen readers. Pass `null` when the spinner is decorative
   * (for example inside a button that already says "Saving…").
   */
  label?: string | null;
}

/** Small indeterminate progress ring. Inherits `currentColor` so it works in any button variant. */
export const Spinner = forwardRef<HTMLSpanElement, SpinnerProps>(function Spinner(
  { className, label = 'Loading', ...props },
  ref,
) {
  return (
    <span
      ref={ref}
      role={label === null ? undefined : 'status'}
      aria-label={label ?? undefined}
      aria-hidden={label === null ? true : undefined}
      data-slot="spinner"
      className={cn(
        'inline-block size-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none',
        className,
      )}
      {...props}
    />
  );
});

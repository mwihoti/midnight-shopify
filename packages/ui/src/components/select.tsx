import { ChevronDownIcon } from 'lucide-react';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';

import { cn } from '../lib/cn.js';

export type SelectProps = ComponentPropsWithoutRef<'select'>;

/**
 * Native `<select>` styled like `Input` (M1 design §5.3): same height, border, focus ring and
 * `aria-invalid` treatment, with a decorative chevron in place of the browser arrow. No Radix: it
 * works inside server-rendered forms and with plain `FormData`. Render `<option>` children as usual.
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, ...props },
  ref,
) {
  return (
    <span data-slot="select-wrapper" className="relative flex w-full min-w-0">
      <select
        ref={ref}
        data-slot="select"
        className={cn(
          'flex h-10 w-full min-w-0 appearance-none rounded-md border border-input bg-background py-2 pl-3 pr-9 text-sm shadow-xs',
          'transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50',
          'aria-invalid:border-destructive aria-invalid:ring-destructive/30',
          'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
      <ChevronDownIcon
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 select-none text-muted-foreground"
      />
    </span>
  );
});

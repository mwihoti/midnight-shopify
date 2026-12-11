import { forwardRef, type ComponentPropsWithoutRef } from 'react';

import { cn } from '../lib/cn.js';

export type LabelProps = ComponentPropsWithoutRef<'label'>;

/**
 * Plain `<label>` with shadcn styling. Pair with `htmlFor` + the control's `id`, and put the
 * control after the label inside a wrapper if you want the `peer-disabled` styles to kick in.
 */
export const Label = forwardRef<HTMLLabelElement, LabelProps>(function Label(
  { className, ...props },
  ref,
) {
  return (
    <label
      ref={ref}
      data-slot="label"
      className={cn(
        'flex select-none items-center gap-2 text-sm font-medium leading-none',
        'peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        'group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50',
        className,
      )}
      {...props}
    />
  );
});

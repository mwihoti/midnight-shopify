import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';

import { cn } from '../lib/cn.js';

export interface EmptyStateProps extends Omit<ComponentPropsWithoutRef<'div'>, 'title'> {
  /** Decorative icon shown in a soft circle above the title. */
  icon?: ReactNode;
  /** Empty-state heading; keep the level consistent with the page outline. */
  title: ReactNode;
  titleAs?: 'h2' | 'h3';
  description?: ReactNode;
  /** Primary call to action (a Button/Link). */
  action?: ReactNode;
  /** Optional secondary hint shown under the action. */
  hint?: ReactNode;
}

/**
 * Friendly placeholder for a list that has nothing in it yet. Explains what will appear here and
 * gives the visitor the next step, instead of leaving a bare table header.
 */
export const EmptyState = forwardRef<HTMLDivElement, EmptyStateProps>(function EmptyState(
  { className, icon, title, titleAs: Heading = 'h2', description, action, hint, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      data-slot="empty-state"
      className={cn(
        'flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border bg-muted/30 px-6 py-12 text-center',
        className,
      )}
      {...props}
    >
      {icon === undefined ? null : (
        <div
          aria-hidden="true"
          className="flex size-11 items-center justify-center rounded-full bg-background text-muted-foreground shadow-card ring-1 ring-border [&>svg]:size-5"
        >
          {icon}
        </div>
      )}
      <div className="space-y-1.5">
        <Heading className="text-base font-semibold tracking-tight">{title}</Heading>
        {description === undefined ? null : (
          <p className="mx-auto max-w-md text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {action === undefined ? null : <div className="mt-1">{action}</div>}
      {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
});

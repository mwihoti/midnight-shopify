import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';

import { cn } from '../lib/cn.js';

export const badgeVariants = cva(
  [
    'inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium',
    'transition-[color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/50 [&>svg]:pointer-events-none [&>svg]:size-3',
  ],
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground [a&]:hover:bg-primary/90',
        secondary:
          'border-transparent bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90',
        outline: 'text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
        destructive:
          'border-transparent bg-destructive text-destructive-foreground [a&]:hover:bg-destructive/90',
        success: 'border-transparent bg-success text-success-foreground',
        warning: 'border-transparent bg-warning text-warning-foreground',
        info: 'border-transparent bg-info text-info-foreground',
        /**
         * Mandatory labelling variants (plan sections 2 and 13: "label every simulation").
         * Deliberately loud: amber fill, dashed border, uppercase, mono. Use `simulation` for fake
         * adapters / stubbed data and `testnet` for non-production chains or sandbox providers.
         * The badge TEXT must still say what it is ("Simulation", "Testnet") -- colour alone is
         * not a label for screen-reader users.
         */
        simulation:
          'border-dashed border-simulation-foreground/60 bg-simulation font-mono font-semibold uppercase tracking-wider text-simulation-foreground',
        testnet:
          'border-dashed border-simulation-foreground/60 bg-simulation/40 font-mono font-semibold uppercase tracking-wider text-simulation-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>;

/** Variants that exist purely to flag non-production / fake behaviour. */
export const LABELLING_BADGE_VARIANTS: ReadonlyArray<BadgeVariant> = ['simulation', 'testnet'];

export interface BadgeProps
  extends ComponentPropsWithoutRef<'span'>, VariantProps<typeof badgeVariants> {
  /** Render the child element (e.g. a link) instead of a `<span>`. */
  asChild?: boolean;
}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { className, variant, asChild = false, ...props },
  ref,
) {
  const Comp = asChild ? Slot : 'span';
  return (
    <Comp
      ref={ref}
      data-slot="badge"
      data-variant={variant ?? 'default'}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
});

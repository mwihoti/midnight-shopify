import type { CredentialState, OrderState, PaymentState, RefundState } from '@veilcommerce/shared';
import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';

import { cn } from '../lib/cn.js';

/**
 * StatusPill maps the plan section 6 state machines (order / payment / credential / refund,
 * defined in @veilcommerce/shared `states.ts`) to a small set of visual tones.
 *
 * The maps below are checked with `satisfies Record<State, StatusTone>`, so adding a state to
 * @veilcommerce/shared without mapping it here is a type error. At runtime the component
 * accepts any string (API payloads are strings) and falls back to the `neutral` tone.
 */

export type StatusTone = 'neutral' | 'pending' | 'info' | 'success' | 'warning' | 'danger';

export type StatusKind = 'order' | 'payment' | 'credential' | 'refund';

export const ORDER_STATUS_TONES = {
  pending_payment: 'pending',
  paid: 'info',
  fulfilled: 'success',
  expired: 'neutral',
  cancelled: 'neutral',
  payment_exception: 'danger',
} as const satisfies Record<OrderState, StatusTone>;

export const PAYMENT_STATUS_TONES = {
  created: 'neutral',
  pending: 'pending',
  settled: 'success',
  expired: 'neutral',
  failed: 'danger',
  exception: 'danger',
} as const satisfies Record<PaymentState, StatusTone>;

export const CREDENTIAL_STATUS_TONES = {
  unclaimed: 'neutral',
  issuing: 'pending',
  active: 'success',
  revoked: 'warning',
  issue_failed: 'danger',
} as const satisfies Record<CredentialState, StatusTone>;

export const REFUND_STATUS_TONES = {
  none: 'neutral',
  refund_pending: 'pending',
  refunded: 'warning',
  refund_rejected: 'neutral',
} as const satisfies Record<RefundState, StatusTone>;

const TONE_MAPS: Record<StatusKind, Readonly<Record<string, StatusTone>>> = {
  order: ORDER_STATUS_TONES,
  payment: PAYMENT_STATUS_TONES,
  credential: CREDENTIAL_STATUS_TONES,
  refund: REFUND_STATUS_TONES,
};

/** Resolve the tone for a (kind, status) pair; unknown statuses are `neutral`. */
export function statusTone(kind: StatusKind, status: string): StatusTone {
  const map = TONE_MAPS[kind];
  // hasOwn guards against prototype keys ("constructor", "toString") coming from API strings.
  return Object.hasOwn(map, status) ? (map[status] ?? 'neutral') : 'neutral';
}

/** `pending_payment` -> `Pending payment`. */
export function humanizeStatus(status: string): string {
  const words = status.replace(/[_-]+/g, ' ').trim();
  return words.length === 0 ? status : words.charAt(0).toUpperCase() + words.slice(1);
}

export const statusPillVariants = cva(
  'inline-flex w-fit shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium',
  {
    variants: {
      tone: {
        neutral: 'border-border bg-muted text-muted-foreground',
        pending: 'border-info/30 bg-info/10 text-info',
        info: 'border-info/30 bg-info/10 text-info',
        success: 'border-success/30 bg-success/10 text-success',
        warning: 'border-warning/60 bg-warning/15 text-warning-foreground',
        danger: 'border-destructive/30 bg-destructive/10 text-destructive',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
);

const DOT_CLASSES: Record<StatusTone, string> = {
  neutral: 'bg-muted-foreground',
  pending: 'bg-info animate-pulse motion-reduce:animate-none',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
};

type StatusByKind = {
  order: OrderState;
  payment: PaymentState;
  credential: CredentialState;
  refund: RefundState;
};

type StatusPillOwnProps<K extends StatusKind> = {
  kind: K;
  /** Known states are suggested; any string is accepted (falls back to the neutral tone). */
  status: StatusByKind[K] | (string & {});
  /** Override the auto-humanised text. */
  label?: string;
  /** Force a tone regardless of the mapping (e.g. to highlight an operator-flagged row). */
  tone?: StatusTone;
  /** Hide the leading dot. */
  hideDot?: boolean;
};

export type StatusPillProps<K extends StatusKind = StatusKind> = Omit<
  ComponentPropsWithoutRef<'span'>,
  keyof StatusPillOwnProps<K> | keyof VariantProps<typeof statusPillVariants>
> &
  StatusPillOwnProps<K>;

export const StatusPill = forwardRef<HTMLSpanElement, StatusPillProps>(function StatusPill(
  { kind, status, label, tone, hideDot = false, className, ...props },
  ref,
) {
  const resolvedTone = tone ?? statusTone(kind, status);
  return (
    <span
      ref={ref}
      data-slot="status-pill"
      data-kind={kind}
      data-status={status}
      data-tone={resolvedTone}
      className={cn(statusPillVariants({ tone: resolvedTone }), className)}
      {...props}
    >
      {hideDot ? null : (
        <span
          aria-hidden="true"
          className={cn('size-1.5 rounded-full', DOT_CLASSES[resolvedTone])}
        />
      )}
      {label ?? humanizeStatus(status)}
    </span>
  );
});

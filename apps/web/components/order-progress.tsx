import { cn } from '@veilcommerce/ui';
import { Check } from 'lucide-react';

export interface OrderProgressProps {
  /** Order lifecycle status from the API. */
  status: string;
  /** True once at least one download link exists. */
  hasDownloads: boolean;
}

interface Step {
  label: string;
  hint: string;
  state: 'done' | 'current' | 'upcoming' | 'attention';
}

function stepsFor(status: string, hasDownloads: boolean): readonly Step[] {
  const failed = status === 'expired' || status === 'cancelled';
  const needsCheck = status === 'payment_exception';
  const paid = status === 'paid' || status === 'fulfilled' || hasDownloads;
  const delivered = status === 'fulfilled' || hasDownloads;

  return [
    {
      label: 'Order placed',
      hint: 'We have your details.',
      state: 'done',
    },
    {
      label: needsCheck ? 'Payment needs a check' : 'Payment confirmed',
      hint: needsCheck
        ? 'The seller is checking this payment.'
        : paid
          ? 'Payment received.'
          : 'Waiting for payment to settle.',
      state: needsCheck ? 'attention' : paid ? 'done' : failed ? 'attention' : 'current',
    },
    {
      label: delivered ? 'Files ready' : 'Files are prepared',
      hint: delivered
        ? 'Your download links are below.'
        : paid
          ? 'Your files are on the way.'
          : 'They unlock right after payment clears.',
      state: delivered ? 'done' : paid ? 'current' : 'upcoming',
    },
  ];
}

const CIRCLE: Record<Step['state'], string> = {
  done: 'border-success bg-success text-success-foreground',
  current: 'border-primary bg-primary text-primary-foreground',
  upcoming: 'border-border bg-background text-muted-foreground',
  attention: 'border-warning bg-warning/30 text-warning-foreground',
};

/** Compact three-step status trail for the buyer order page. */
export function OrderProgress({ status, hasDownloads }: OrderProgressProps) {
  const steps = stepsFor(status, hasDownloads);
  return (
    <ol className="grid gap-4 sm:grid-cols-3" data-slot="order-progress">
      {steps.map((step, index) => (
        <li
          key={step.label}
          aria-current={step.state === 'current' ? 'step' : undefined}
          className="flex items-start gap-3 rounded-lg border border-border bg-card p-4 shadow-card"
        >
          <span
            aria-hidden="true"
            className={cn(
              'mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border text-xs font-semibold',
              CIRCLE[step.state],
            )}
          >
            {step.state === 'done' ? <Check className="size-4" /> : index + 1}
          </span>
          <div className="space-y-0.5">
            <p className="text-sm font-medium">{step.label}</p>
            <p className="text-xs text-muted-foreground">{step.hint}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

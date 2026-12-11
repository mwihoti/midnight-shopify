import {
  CREDENTIAL_STATES,
  ORDER_STATES,
  PAYMENT_STATES,
  REFUND_STATES,
} from '@veilcommerce/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_STATUS_TONES,
  ORDER_STATUS_TONES,
  PAYMENT_STATUS_TONES,
  REFUND_STATUS_TONES,
  StatusPill,
  humanizeStatus,
  statusTone,
} from './status-pill.js';

describe('status tone maps', () => {
  it('cover every state exported by @veilcommerce/shared', () => {
    expect(Object.keys(ORDER_STATUS_TONES).sort()).toEqual([...ORDER_STATES].sort());
    expect(Object.keys(PAYMENT_STATUS_TONES).sort()).toEqual([...PAYMENT_STATES].sort());
    expect(Object.keys(CREDENTIAL_STATUS_TONES).sort()).toEqual([...CREDENTIAL_STATES].sort());
    expect(Object.keys(REFUND_STATUS_TONES).sort()).toEqual([...REFUND_STATES].sort());
  });

  it('maps the plan section 6 happy paths and exceptions sensibly', () => {
    expect(statusTone('order', 'pending_payment')).toBe('pending');
    expect(statusTone('order', 'paid')).toBe('info');
    expect(statusTone('order', 'fulfilled')).toBe('success');
    expect(statusTone('order', 'payment_exception')).toBe('danger');
    expect(statusTone('payment', 'settled')).toBe('success');
    expect(statusTone('payment', 'exception')).toBe('danger');
    expect(statusTone('credential', 'active')).toBe('success');
    expect(statusTone('credential', 'revoked')).toBe('warning');
    expect(statusTone('credential', 'issue_failed')).toBe('danger');
    expect(statusTone('refund', 'refunded')).toBe('warning');
  });

  it('falls back to neutral for unknown statuses instead of throwing', () => {
    expect(statusTone('order', 'something_new')).toBe('neutral');
    // Prototype keys must not leak through the lookup.
    expect(statusTone('payment', 'constructor')).toBe('neutral');
  });
});

describe('humanizeStatus', () => {
  it('turns snake_case into a sentence-case label', () => {
    expect(humanizeStatus('pending_payment')).toBe('Pending payment');
    expect(humanizeStatus('issue_failed')).toBe('Issue failed');
    expect(humanizeStatus('paid')).toBe('Paid');
    expect(humanizeStatus('')).toBe('');
  });
});

describe('StatusPill', () => {
  it('renders a humanised label with tone classes and data attributes', () => {
    render(<StatusPill kind="order" status="pending_payment" />);
    const pill = screen.getByText('Pending payment');
    expect(pill).toHaveAttribute('data-slot', 'status-pill');
    expect(pill).toHaveAttribute('data-kind', 'order');
    expect(pill).toHaveAttribute('data-status', 'pending_payment');
    expect(pill).toHaveAttribute('data-tone', 'pending');
    expect(pill.className).toContain('text-info');
    expect(pill.className).toContain('rounded-full');
  });

  it('uses danger styling for exceptions and success for settled payments', () => {
    render(
      <>
        <StatusPill kind="payment" status="exception" />
        <StatusPill kind="payment" status="settled" />
      </>,
    );
    expect(screen.getByText('Exception').className).toContain('text-destructive');
    expect(screen.getByText('Settled').className).toContain('text-success');
  });

  it('accepts a custom label and a forced tone', () => {
    render(<StatusPill kind="credential" status="active" label="Claimed" tone="warning" />);
    const pill = screen.getByText('Claimed');
    expect(pill).toHaveAttribute('data-tone', 'warning');
    expect(pill.className).toContain('text-warning-foreground');
  });

  it('renders unknown API statuses neutrally and can hide the dot', () => {
    const { container } = render(<StatusPill kind="refund" status="mystery_state" hideDot />);
    const pill = screen.getByText('Mystery state');
    expect(pill).toHaveAttribute('data-tone', 'neutral');
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });

  it('marks the decorative dot as aria-hidden', () => {
    const { container } = render(<StatusPill kind="order" status="paid" />);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  });
});

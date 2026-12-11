import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Badge, LABELLING_BADGE_VARIANTS, badgeVariants } from './badge.js';

describe('Badge', () => {
  it('renders a span with the default variant', () => {
    render(<Badge>Draft</Badge>);
    const badge = screen.getByText('Draft');
    expect(badge.tagName).toBe('SPAN');
    expect(badge).toHaveAttribute('data-slot', 'badge');
    expect(badge).toHaveAttribute('data-variant', 'default');
    expect(badge.className).toContain('bg-primary');
  });

  it.each([
    ['secondary', 'bg-secondary'],
    ['outline', 'text-foreground'],
    ['destructive', 'bg-destructive'],
    ['success', 'bg-success'],
    ['warning', 'bg-warning'],
    ['info', 'bg-info'],
  ] as const)('applies the %s variant classes', (variant, expected) => {
    render(<Badge variant={variant}>{variant}</Badge>);
    const badge = screen.getByText(variant);
    expect(badge).toHaveAttribute('data-variant', variant);
    expect(badge.className).toContain(expected);
  });

  it('has loud, distinct simulation and testnet labelling variants', () => {
    render(
      <>
        <Badge variant="simulation">Simulation</Badge>
        <Badge variant="testnet">Testnet</Badge>
      </>,
    );
    const simulation = screen.getByText('Simulation');
    const testnet = screen.getByText('Testnet');
    for (const badge of [simulation, testnet]) {
      expect(badge.className).toContain('border-dashed');
      expect(badge.className).toContain('uppercase');
      expect(badge.className).toContain('font-mono');
      expect(badge.className).toContain('text-simulation-foreground');
      // Must not look like an ordinary brand badge.
      expect(badge.className).not.toContain('bg-primary');
    }
    expect(simulation.className).toContain('bg-simulation');
    expect(LABELLING_BADGE_VARIANTS).toEqual(['simulation', 'testnet']);
    expect(badgeVariants({ variant: 'simulation' })).toContain('bg-simulation');
  });

  it('supports asChild to render a link', () => {
    render(
      <Badge asChild variant="outline">
        <a href="/orders?status=paid">Paid</a>
      </Badge>,
    );
    const link = screen.getByRole('link', { name: 'Paid' });
    expect(link).toHaveAttribute('href', '/orders?status=paid');
    expect(link).toHaveAttribute('data-slot', 'badge');
    expect(link.className).toContain('rounded-md');
  });

  it('lets the caller className override conflicting utilities', () => {
    render(<Badge className="rounded-full">Pill</Badge>);
    const badge = screen.getByText('Pill');
    expect(badge.className).toContain('rounded-full');
    expect(badge.className).not.toContain('rounded-md');
  });
});

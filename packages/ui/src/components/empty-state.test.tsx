import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EmptyState } from './empty-state.js';

describe('EmptyState', () => {
  it('renders a heading, description and action', () => {
    render(
      <EmptyState
        title="No orders yet"
        description="Orders appear once a buyer checks out."
        action={<a href="/new">Create product</a>}
      />,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'No orders yet' })).toBeInTheDocument();
    expect(screen.getByText('Orders appear once a buyer checks out.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create product' })).toBeInTheDocument();
  });

  it('supports a smaller heading level and an icon', () => {
    render(<EmptyState title="Nothing here" titleAs="h3" icon={<svg data-testid="icon" />} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Nothing here' })).toBeInTheDocument();
    expect(screen.getByTestId('icon').parentElement).toHaveAttribute('aria-hidden', 'true');
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Spinner } from './spinner.js';

describe('Spinner', () => {
  it('announces itself as a status by default', () => {
    render(<Spinner />);
    expect(screen.getByRole('status')).toHaveAttribute('data-slot', 'spinner');
    expect(screen.getByRole('status')).toHaveAccessibleName('Loading');
  });

  it('is hidden from assistive tech when decorative', () => {
    render(<Spinner label={null} />);
    expect(screen.queryByRole('status')).toBeNull();
    const spinner = document.querySelector('[data-slot="spinner"]');
    expect(spinner).toHaveAttribute('aria-hidden', 'true');
  });

  it('merges custom classes', () => {
    render(<Spinner className="size-6 text-primary" />);
    expect(screen.getByRole('status').className).toContain('size-6');
  });
});

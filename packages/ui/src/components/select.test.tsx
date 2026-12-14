import { render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';

import { Label } from './label.js';
import { Select } from './select.js';

describe('Select', () => {
  it('renders a native select with its options, associated with a Label', () => {
    render(
      <div>
        <Label htmlFor="currency">Currency</Label>
        <Select id="currency" name="currency" defaultValue="USD">
          <option value="USD">USD</option>
          <option value="EUR">EUR</option>
        </Select>
      </div>,
    );
    const select = screen.getByLabelText('Currency');
    expect(select.tagName).toBe('SELECT');
    expect(select).toHaveAttribute('data-slot', 'select');
    expect(select).toHaveAttribute('name', 'currency');
    expect(select).toHaveValue('USD');
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('is styled like Input and hides the decorative chevron from assistive tech', () => {
    const { container } = render(
      <Select aria-label="Status">
        <option>draft</option>
      </Select>,
    );
    const select = screen.getByLabelText('Status');
    for (const cls of ['h-10', 'rounded-md', 'border-input', 'bg-background', 'appearance-none']) {
      expect(select.className).toContain(cls);
    }
    const wrapper = container.querySelector('[data-slot="select-wrapper"]');
    expect(wrapper).not.toBeNull();
    const icon = wrapper?.querySelector('svg');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon?.getAttribute('class')).toContain('pointer-events-none');
  });

  it('forwards the ref, passes native props through and lets className win conflicts', () => {
    const ref = createRef<HTMLSelectElement>();
    render(
      <Select ref={ref} aria-label="Role" className="h-12" disabled aria-invalid required>
        <option>member</option>
      </Select>,
    );
    const select = screen.getByLabelText('Role');
    expect(ref.current).toBe(select);
    expect(select).toBeDisabled();
    expect(select).toBeRequired();
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select.className).toContain('h-12');
    expect(select.className).not.toContain('h-10');
  });
});

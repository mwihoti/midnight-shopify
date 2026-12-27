import { render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';

import { Button, buttonVariants } from './button.js';
import { cn } from '../lib/cn.js';

describe('Button', () => {
  it('renders a button with default type and variant classes', () => {
    render(<Button>Buy now</Button>);
    const button = screen.getByRole('button', { name: 'Buy now' });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-slot', 'button');
    expect(button.className).toContain('bg-primary');
    expect(button.className).toContain('h-10');
  });

  it('respects an explicit type and applies variant + size classes', () => {
    render(
      <Button type="submit" variant="destructive" size="sm">
        Delete
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Delete' });
    expect(button).toHaveAttribute('type', 'submit');
    expect(button.className).toContain('bg-destructive');
    expect(button.className).toContain('h-9');
    expect(button.className).not.toContain('bg-primary');
  });

  it('merges a caller className and lets it win conflicts', () => {
    render(<Button className="h-12">Tall</Button>);
    const button = screen.getByRole('button', { name: 'Tall' });
    expect(button.className).toContain('h-12');
    expect(button.className).not.toContain('h-10');
  });

  it('supports asChild to render an anchor without forcing a type attribute', () => {
    render(
      <Button asChild variant="outline">
        <a href="/s/demo">Visit store</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Visit store' });
    expect(link).toHaveAttribute('href', '/s/demo');
    expect(link).not.toHaveAttribute('type');
    expect(link.className).toContain('border');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('forwards refs to the underlying element', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>Ref</Button>);
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });

  it('is not clickable when disabled', () => {
    render(<Button disabled>Nope</Button>);
    expect(screen.getByRole('button', { name: 'Nope' })).toBeDisabled();
  });

  it('exposes buttonVariants for composing classes elsewhere', () => {
    expect(buttonVariants({ variant: 'link' })).toContain('underline-offset-4');
  });

  it('shows a spinner and blocks interaction while loading', () => {
    render(<Button loading>Saving</Button>);
    const button = screen.getByRole('button', { name: 'Saving' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull();
  });
});

describe('cn', () => {
  it('merges conflicting tailwind classes', () => {
    expect(cn('px-2', 'px-4', { hidden: false, block: true })).toBe('px-4 block');
  });
});

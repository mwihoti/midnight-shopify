import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Alert, AlertDescription, AlertTitle } from './alert.js';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './card.js';
import { Input } from './input.js';
import { Label } from './label.js';
import { Separator } from './separator.js';
import { Skeleton } from './skeleton.js';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './table.js';
import { Textarea } from './textarea.js';

describe('form primitives', () => {
  it('Label + Input are associated and Input defaults to type=text', () => {
    render(
      <div>
        <Label htmlFor="slug">Store slug</Label>
        <Input id="slug" placeholder="my-store" />
      </div>,
    );
    const input = screen.getByLabelText('Store slug');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('data-slot', 'input');
    expect(input.className).toContain('border-input');
  });

  it('Textarea renders with merged classes', () => {
    render(<Textarea aria-label="Description" className="min-h-40" />);
    const textarea = screen.getByLabelText('Description');
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea.className).toContain('min-h-40');
    expect(textarea.className).not.toContain('min-h-20');
  });
});

describe('Card', () => {
  it('composes header, title, description, action, content and footer', () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle as="h2">Orders</CardTitle>
          <CardDescription>Nothing yet (M1).</CardDescription>
          <CardAction>action</CardAction>
        </CardHeader>
        <CardContent>body</CardContent>
        <CardFooter>footer</CardFooter>
      </Card>,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Orders' })).toHaveAttribute(
      'data-slot',
      'card-title',
    );
    expect(screen.getByText('Nothing yet (M1).').className).toContain('text-muted-foreground');
    expect(screen.getByText('action')).toHaveAttribute('data-slot', 'card-action');
    expect(screen.getByText('body')).toHaveAttribute('data-slot', 'card-content');
    expect(screen.getByText('footer')).toHaveAttribute('data-slot', 'card-footer');
  });
});

describe('Alert', () => {
  it('has role=alert and variant classes', () => {
    render(
      <Alert variant="simulation">
        <AlertTitle>Simulation mode</AlertTitle>
        <AlertDescription>No real money moves here.</AlertDescription>
      </Alert>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('data-variant', 'simulation');
    expect(alert.className).toContain('border-dashed');
    expect(screen.getByText('Simulation mode')).toHaveAttribute('data-slot', 'alert-title');
    expect(screen.getByText('No real money moves here.')).toHaveAttribute(
      'data-slot',
      'alert-description',
    );
  });

  it('allows overriding the role (e.g. status for non-urgent notices)', () => {
    render(<Alert role="status">Saved</Alert>);
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
  });
});

describe('Table', () => {
  it('renders semantic table markup with column headers', () => {
    render(
      <Table>
        <TableCaption>Recent orders</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Order</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>#1</TableCell>
            <TableCell>paid</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getByRole('table', { name: 'Recent orders' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(2);
    expect(screen.getByRole('columnheader', { name: 'Order' })).toHaveAttribute('scope', 'col');
    expect(screen.getByRole('cell', { name: '#1' })).toHaveAttribute('data-slot', 'table-cell');
  });
});

describe('Skeleton and Separator', () => {
  it('Skeleton is hidden from assistive tech', () => {
    const { container } = render(<Skeleton className="h-4 w-24" />);
    const skeleton = container.firstElementChild;
    expect(skeleton).toHaveAttribute('aria-hidden', 'true');
    expect(skeleton?.className).toContain('animate-pulse');
  });

  it('Separator is decorative by default and semantic when asked', () => {
    const { container, rerender } = render(<Separator />);
    expect(container.firstElementChild).toHaveAttribute('role', 'none');
    expect(container.firstElementChild?.className).toContain('h-px');

    rerender(<Separator decorative={false} orientation="vertical" />);
    const separator = screen.getByRole('separator');
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    expect(separator.className).toContain('w-px');
  });
});

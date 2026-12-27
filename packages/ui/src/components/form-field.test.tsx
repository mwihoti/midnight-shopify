import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FieldDescription, FieldError, FormField, formFieldIds } from './form-field.js';
import { Input } from './input.js';
import { Select } from './select.js';
import { Textarea } from './textarea.js';

describe('FormField', () => {
  it('associates the label with the control and injects the id', () => {
    render(
      <FormField label="Store name" htmlFor="name">
        <Input name="name" />
      </FormField>,
    );
    const input = screen.getByLabelText('Store name');
    expect(input).toHaveAttribute('id', 'name');
    expect(input).toHaveAttribute('name', 'name');
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).toBeNull();
    const field = input.closest('[data-slot="form-field"]');
    expect(field).not.toBeNull();
    expect(field).not.toHaveAttribute('data-invalid');
  });

  it('wires the description through aria-describedby', () => {
    render(
      <FormField label="Slug" htmlFor="slug" description="Lowercase letters, digits and hyphens.">
        <Input name="slug" />
      </FormField>,
    );
    const input = screen.getByLabelText('Slug');
    const { descriptionId } = formFieldIds('slug');
    expect(input).toHaveAttribute('aria-describedby', descriptionId);
    expect(input).toHaveAccessibleDescription('Lowercase letters, digits and hyphens.');
    expect(screen.getByText('Lowercase letters, digits and hyphens.')).toHaveAttribute(
      'id',
      descriptionId,
    );
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('renders the error with role=alert and marks the control invalid', () => {
    render(
      <FormField
        label="Email"
        htmlFor="email"
        description="We never share it."
        error="Enter a valid email"
      >
        <Input name="email" type="email" />
      </FormField>,
    );
    const input = screen.getByLabelText('Email');
    const { descriptionId, errorId } = formFieldIds('email');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Enter a valid email');
    expect(alert).toHaveAttribute('id', errorId);
    expect(alert).toHaveAttribute('data-slot', 'field-error');
    expect(alert.className).toContain('text-destructive');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', `${descriptionId} ${errorId}`);
    expect(input).toHaveAccessibleDescription('We never share it. Enter a valid email');
    expect(input.closest('[data-slot="form-field"]')).toHaveAttribute('data-invalid', 'true');
  });

  it('treats an empty error as no error', () => {
    render(
      <FormField label="Email" htmlFor="email" error="">
        <Input />
      </FormField>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid');
  });

  it('marks required labels with a decorative asterisk', () => {
    render(
      <FormField label="Email" htmlFor="email" required>
        <Input name="email" type="email" required />
      </FormField>,
    );
    const input = screen.getByRole('textbox', { name: 'Email' });
    expect(input).toBeRequired();
    expect(input.closest('[data-slot="form-field"]')?.textContent).toContain('*');
  });

  it('keeps aria-describedby values the caller already set', () => {
    render(
      <>
        <p id="policy">Password policy</p>
        <FormField label="Password" htmlFor="password" error="Too short">
          <Input type="password" aria-describedby="policy" />
        </FormField>
      </>,
    );
    expect(screen.getByLabelText('Password')).toHaveAttribute(
      'aria-describedby',
      `policy ${formFieldIds('password').errorId}`,
    );
  });

  it('works with Select and Textarea controls', () => {
    render(
      <>
        <FormField label="Currency" htmlFor="currency" error="Pick one">
          <Select name="currency" defaultValue="">
            <option value="">Choose</option>
            <option value="USD">USD</option>
          </Select>
        </FormField>
        <FormField label="Description" htmlFor="description" description="Max 500 characters.">
          <Textarea name="description" />
        </FormField>
      </>,
    );
    const select = screen.getByLabelText('Currency');
    expect(select.tagName).toBe('SELECT');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select).toHaveAttribute('aria-describedby', formFieldIds('currency').errorId);
    const textarea = screen.getByLabelText('Description');
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea).toHaveAccessibleDescription('Max 500 characters.');
  });

  it('supports a render-function child that spreads the control props itself', () => {
    render(
      <FormField label="Accent colour" htmlFor="accent" error="Use #rrggbb">
        {(control) => <input {...control} type="text" data-testid="raw" />}
      </FormField>,
    );
    const input = screen.getByTestId('raw');
    expect(input).toHaveAttribute('id', 'accent');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', formFieldIds('accent').errorId);
    expect(screen.getByLabelText('Accent colour')).toBe(input);
  });

  it('merges className on the wrapper and the label', () => {
    render(
      <FormField label="Name" htmlFor="n" className="gap-4" labelClassName="text-base">
        <Input />
      </FormField>,
    );
    const field = screen.getByLabelText('Name').closest('[data-slot="form-field"]');
    expect(field?.className).toContain('gap-4');
    expect(field?.className).not.toContain('gap-2');
    expect(screen.getByText('Name').className).toContain('text-base');
  });
});

describe('FieldError and FieldDescription', () => {
  it('FieldError renders nothing without a message and an alert with one', () => {
    const { container, rerender } = render(<FieldError />);
    expect(container).toBeEmptyDOMElement();
    rerender(<FieldError>{null}</FieldError>);
    expect(container).toBeEmptyDOMElement();
    rerender(<FieldError id="e">Required</FieldError>);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('id', 'e');
    expect(alert).toHaveTextContent('Required');
  });

  it('FieldError role can be overridden and FieldDescription is muted helper text', () => {
    render(
      <>
        <FieldError role="status">Saved</FieldError>
        <FieldDescription>Helper</FieldDescription>
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    const description = screen.getByText('Helper');
    expect(description).toHaveAttribute('data-slot', 'field-description');
    expect(description.className).toContain('text-muted-foreground');
  });

  it('formFieldIds derives stable ids', () => {
    expect(formFieldIds('email')).toEqual({
      descriptionId: 'email-description',
      errorId: 'email-error',
    });
  });
});

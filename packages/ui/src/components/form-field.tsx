import {
  cloneElement,
  forwardRef,
  isValidElement,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import { CircleAlert } from 'lucide-react';

import { cn } from '../lib/cn.js';
import { Label } from './label.js';

/** Deterministic ids for the description and error text of the control with id `controlId`. */
export function formFieldIds(controlId: string): { descriptionId: string; errorId: string } {
  return { descriptionId: `${controlId}-description`, errorId: `${controlId}-error` };
}

export type FieldErrorProps = ComponentPropsWithoutRef<'p'>;

/**
 * Validation message for one control. `role="alert"` so screen readers announce it when it
 * appears; renders nothing when there is no message, so it can stay in the tree unconditionally.
 */
export const FieldError = forwardRef<HTMLParagraphElement, FieldErrorProps>(function FieldError(
  { className, children, role = 'alert', ...props },
  ref,
) {
  if (children === null || children === undefined || children === false || children === '') {
    return null;
  }
  return (
    <p
      ref={ref}
      role={role}
      data-slot="field-error"
      className={cn('flex items-start gap-1.5 text-sm font-medium text-destructive', className)}
      {...props}
    >
      <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
});

export type FieldDescriptionProps = ComponentPropsWithoutRef<'p'>;

/** Helper text for one control; linked through `aria-describedby` by `FormField`. */
export const FieldDescription = forwardRef<HTMLParagraphElement, FieldDescriptionProps>(
  function FieldDescription({ className, ...props }, ref) {
    return (
      <p
        ref={ref}
        data-slot="field-description"
        className={cn('text-sm text-muted-foreground', className)}
        {...props}
      />
    );
  },
);

/** Attributes `FormField` injects into its control. */
export interface FormFieldControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}

export interface FormFieldProps extends Omit<ComponentPropsWithoutRef<'div'>, 'children'> {
  /** Visible label text (rendered in a `Label`). */
  label: ReactNode;
  /** The control's id; also used to derive the description and error ids. */
  htmlFor: string;
  /** Optional helper text under the control. */
  description?: ReactNode;
  /** Optional validation message (rendered with `role="alert"`); its presence marks the control invalid. */
  error?: ReactNode;
  /** Marks the visible label with an asterisk; set `required` on the control itself as well. */
  required?: boolean;
  /** Extra classes for the `Label`. */
  labelClassName?: string;
  /**
   * The control: a single element (`Input`, `Select`, `Textarea`, ...) that receives `id`,
   * `aria-describedby` and `aria-invalid`, or a render function that gets those props to spread.
   */
  children: ReactElement | ((control: FormFieldControlProps) => ReactNode);
}

function hasMessage(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false && node !== '';
}

/**
 * Label + control + optional description/error, wired for assistive tech (M1 design §5.3):
 * the label points at the control through `htmlFor`, the control gets `aria-describedby` listing
 * the description and error ids that are rendered, and `aria-invalid="true"` whenever `error` is
 * set. Works in server components: no state, no context, no effects.
 *
 * ```tsx
 * <FormField label="Email" htmlFor="email" error={errors.email}>
 *   <Input name="email" type="email" autoComplete="email" />
 * </FormField>
 * ```
 */
export const FormField = forwardRef<HTMLDivElement, FormFieldProps>(function FormField(
  {
    label,
    htmlFor,
    description,
    error,
    required = false,
    labelClassName,
    className,
    children,
    ...props
  },
  ref,
) {
  const { descriptionId, errorId } = formFieldIds(htmlFor);
  const showDescription = hasMessage(description);
  const showError = hasMessage(error);
  const describedBy = [showDescription ? descriptionId : null, showError ? errorId : null]
    .filter((id): id is string => id !== null)
    .join(' ');

  const controlProps: FormFieldControlProps = {
    id: htmlFor,
    'aria-describedby': describedBy.length > 0 ? describedBy : undefined,
    'aria-invalid': showError ? true : undefined,
  };

  let control: ReactNode;
  if (typeof children === 'function') {
    control = children(controlProps);
  } else if (isValidElement<Record<string, unknown>>(children)) {
    const existing = children.props['aria-describedby'];
    control = cloneElement(children, {
      ...controlProps,
      // Keep whatever the caller already listed and append ours.
      'aria-describedby':
        typeof existing === 'string' && existing.length > 0
          ? [existing, controlProps['aria-describedby']].filter(Boolean).join(' ')
          : controlProps['aria-describedby'],
    });
  } else {
    control = children;
  }

  return (
    <div
      ref={ref}
      data-slot="form-field"
      data-invalid={showError ? 'true' : undefined}
      className={cn('grid gap-2', className)}
      {...props}
    >
      <Label htmlFor={htmlFor} className={labelClassName}>
        {label}
        {required ? (
          <span aria-hidden="true" className="text-destructive">
            *
          </span>
        ) : null}
      </Label>
      {control}
      {showDescription ? (
        <FieldDescription id={descriptionId}>{description}</FieldDescription>
      ) : null}
      <FieldError id={errorId}>{showError ? error : null}</FieldError>
    </div>
  );
});

// @veilcommerce/ui -- design system barrel. Consumed as TypeScript source (see package.json
// "exports"); Next.js transpiles it via `transpilePackages`.

export { cn } from './lib/cn.js';

export { Button, buttonVariants, type ButtonProps } from './components/button.js';
export { Input, type InputProps } from './components/input.js';
export { Label, type LabelProps } from './components/label.js';
export { Textarea, type TextareaProps } from './components/textarea.js';
export { Select, type SelectProps } from './components/select.js';
export {
  FormField,
  FieldError,
  FieldDescription,
  formFieldIds,
  type FormFieldProps,
  type FormFieldControlProps,
  type FieldErrorProps,
  type FieldDescriptionProps,
} from './components/form-field.js';
export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardAction,
  CardContent,
  CardFooter,
  type CardProps,
  type CardTitleProps,
} from './components/card.js';
export {
  Badge,
  badgeVariants,
  LABELLING_BADGE_VARIANTS,
  type BadgeProps,
  type BadgeVariant,
} from './components/badge.js';
export {
  Alert,
  AlertTitle,
  AlertDescription,
  alertVariants,
  type AlertProps,
} from './components/alert.js';
export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableRow,
  TableHead,
  TableCell,
  TableCaption,
  type TableProps,
} from './components/table.js';
export { Skeleton, type SkeletonProps } from './components/skeleton.js';
export { Spinner, type SpinnerProps } from './components/spinner.js';
export { EmptyState, type EmptyStateProps } from './components/empty-state.js';
export { Separator, type SeparatorProps } from './components/separator.js';
export {
  StatusPill,
  statusPillVariants,
  statusTone,
  humanizeStatus,
  ORDER_STATUS_TONES,
  PAYMENT_STATUS_TONES,
  CREDENTIAL_STATUS_TONES,
  REFUND_STATUS_TONES,
  type StatusPillProps,
  type StatusKind,
  type StatusTone,
} from './components/status-pill.js';

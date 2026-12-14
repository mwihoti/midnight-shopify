# @veilcommerce/ui

Small shadcn/ui-style design system for VeilCommerce: Tailwind CSS v4 tokens plus a handful of
React 19 primitives built with `class-variance-authority`, `clsx`, `tailwind-merge` and
`@radix-ui/react-slot`. It is consumed as TypeScript source (no build step required by consumers).

Status: M0 foundation plus the M1 form helpers (`Select`, `FormField`, `FieldError`). Components
are deliberately few and boring; add more only when a feature needs them.

## Contents

| Area       | Exports                                                                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tokens     | `src/styles/theme.css` (exported as `@veilcommerce/ui/styles/theme.css`; `@veilcommerce/ui/styles.css` is an alias)                                                          |
| Utility    | `cn(...classes)` - `clsx` + `tailwind-merge`                                                                                                                                 |
| Components | `Button`, `Input`, `Label`, `Textarea`, `Select`, `FormField`, `FieldError`, `FieldDescription`, `Card*`, `Badge`, `Alert*`, `Table*`, `Skeleton`, `Separator`, `StatusPill` |
| Helpers    | `buttonVariants`, `badgeVariants`, `alertVariants`, `statusPillVariants`, `statusTone`, `humanizeStatus`, `*_STATUS_TONES`, `LABELLING_BADGE_VARIANTS`, `formFieldIds`       |

All components forward refs, accept `className` (merged with `cn`, so caller utilities win
conflicts) and set a `data-slot` attribute for styling/testing hooks.

## Design tokens

Tokens live in `src/styles/theme.css` as plain CSS custom properties on `:root`, overridden under
`.dark`, and mapped to Tailwind utilities via `@theme inline`. The palette is brand-neutral (greys
plus one restrained indigo accent, all `oklch`); re-theming means editing `--primary` / `--ring`.

| Token group                                                                     | Utilities generated                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `--background`, `--foreground`, `--card*`, `--popover*`                         | `bg-background`, `text-foreground`, `bg-card`, ...           |
| `--primary*`, `--secondary*`, `--muted*`, `--accent*`                           | `bg-primary`, `text-muted-foreground`, `hover:bg-accent` ... |
| `--destructive*`, `--success*`, `--warning*`, `--info*`                         | `bg-destructive`, `text-success`, `border-warning/60`, ...   |
| `--simulation`, `--simulation-foreground`                                       | `bg-simulation`, `text-simulation-foreground`                |
| `--border`, `--input`, `--ring`                                                 | `border-border`, `border-input`, `ring-ring`                 |
| `--radius` (one knob) -> `--radius-sm/md/lg/xl/2xl`                             | `rounded-sm` ... `rounded-2xl`                               |
| `--spacing` (0.25rem base), `--spacing-gutter`, `--container-page`              | `p-4`, `px-gutter`, `max-w-page`                             |
| `--font-sans`, `--font-mono` (honour `--font-geist-sans` / `--font-geist-mono`) | `font-sans`, `font-mono`                                     |

Dark mode: add the `dark` class to `<html>` (or any ancestor). The `@custom-variant dark` rule in
the theme makes `dark:` utilities follow the class rather than the OS preference.

### Simulation / testnet labelling

The plan requires every fake adapter, stub, sandbox provider and non-production chain to be
labelled visibly. Use:

- `<Badge variant="simulation">Simulation</Badge>` for fake payment adapters / seeded data.
- `<Badge variant="testnet">Testnet</Badge>` for non-mainnet Midnight networks or provider sandboxes.
- `<Alert variant="simulation">` for page-level banners.

These variants are intentionally loud (amber, dashed border, uppercase mono). The badge text must
still say what it is; colour alone is not a label.

## Forms (M1)

Server-rendered forms (register, login, store settings) compose three primitives; none of them
needs client state, so they work in server components and with server actions.

- `Select`: a native `<select>` styled like `Input` (same height, border, focus ring,
  `aria-invalid` colours) with a decorative chevron. Pass `<option>` children; no Radix.
- `FormField`: `label` + one control + optional `description` and `error`. It renders a `Label`
  with `htmlFor`, clones the single child control with `id`, `aria-describedby` (description and
  error ids, appended to any value the caller set) and `aria-invalid="true"` while `error` is set.
  Alternatively pass a render function `(control) => <input {...control} />`.
- `FieldError`: the message itself, `role="alert"`, `text-destructive`; renders nothing when empty.
  `FieldDescription` is the muted helper text. `formFieldIds(id)` returns the derived
  `{ descriptionId, errorId }` when you wire things by hand.

```tsx
<FormField label="Email" htmlFor="email" error={fieldErrors.email}>
  <Input name="email" type="email" autoComplete="email" required />
</FormField>
<FormField label="Currency" htmlFor="currency" description="ISO 4217 code">
  <Select name="currency" defaultValue="USD">
    <option value="USD">USD</option>
    <option value="EUR">EUR</option>
  </Select>
</FormField>
```

## Using from Next.js (apps/web)

1. `next.config.ts` must list the package in `transpilePackages` (already done in the scaffold):

   ```ts
   transpilePackages: ['@veilcommerce/ui', '@veilcommerce/shared' /* ... */];
   ```

2. In `app/globals.css`, import Tailwind, then the tokens, and tell Tailwind to scan this package
   so its utility classes are generated:

   ```css
   @import 'tailwindcss';
   @import 'tw-animate-css';
   @import '@veilcommerce/ui/styles/theme.css';

   @source '../../../packages/ui/src';
   ```

3. Import components:

   ```tsx
   import { Button, Card, CardContent, StatusPill } from '@veilcommerce/ui';

   <Button asChild>
     <Link href="/dashboard">Dashboard</Link>
   </Button>
   <StatusPill kind="order" status={order.status} />
   ```

`StatusPill` maps the section 6 state machines from `@veilcommerce/shared` (`OrderState`,
`PaymentState`, `CredentialState`, `RefundState`) to tones (`neutral | pending | info | success |
warning | danger`). The maps are type-checked against the shared enums, so adding a state in
`@veilcommerce/shared` fails `typecheck` here until it is mapped. Unknown runtime strings fall
back to `neutral` rather than throwing.

## Adding a component

1. Create `src/components/<name>.tsx`. Pattern:
   - `forwardRef<HTMLElement, Props>` around a native element (or Radix `Slot` when `asChild`
     makes sense).
   - Variants via `cva(...)`; export the `*Variants` function and the `Props` type.
   - `className={cn(variants({ ... }), className)}` so callers can override.
   - Set `data-slot="<name>"`; pick sensible accessible defaults (roles, `scope`, `aria-*`).
   - Relative imports need explicit `.js` extensions (`../lib/cn.js`).
2. Export it from `src/index.ts`.
3. Add `src/components/<name>.test.tsx` (Vitest + Testing Library + jsdom; see existing tests).
4. If it needs a new colour role, add the `--token` (light + dark) and its `--color-token`
   mapping in `src/styles/theme.css`; never hard-code palette values in components.
5. Run `pnpm --filter @veilcommerce/ui typecheck lint test`.

New third-party dependencies must be pinned to exact versions and justified; prefer native
elements over extra Radix packages until a feature needs them.

## Scripts

- `build` - emits `dist/` via `tsconfig.build.json` (not consumed yet; consumers use `src/`).
- `lint` - `eslint .` (root flat config).
- `typecheck` - `tsc -p tsconfig.json --noEmit`.
- `test` - `vitest run` (jsdom, `@testing-library/jest-dom` matchers via `vitest.setup.ts`).

# UI and copy guide

How the VeilCommerce interface looks and sounds. Read this before adding a page or changing a
label, so new surfaces match the ones that shipped.

## Voice

Write like the seller's sharpest friend who has read the docs: short sentences, concrete nouns,
verbs first. When a sentence needs a clause, split it.

**Do**

- Lead with what the person can do: "Upload the file, wait for Verified, then publish."
- Name the thing: "store", "product", "file", "order", "payment account", "download link".
- Say the honest limit once, in plain words: "This is a byte check, not a malware scan."
- Use contractions: "isn't", "you'll", "we couldn't".
- Use a colon, comma or full stop where a dash would go.
- Keep buttons to 1-3 words and match the heading they sit under: `Place order`, `Save settings`,
  `Create product`, `Add payment account`, `Download file`.

**Don't**

- No milestone tags in customer-facing copy (`M2`, `arrives in M3`, `in this milestone`).
- No internal status codes or API words (`403`, `PATCH`, `base64`, `slug` in prose; `/s/slug` as
  an address token is fine).
- No AI tells: `seamless`, `effortless`, `empower`, `unlock` (except literal download access),
  `elevate`, `leverage`, `curated`, `delight`, `revolutionary`, `cutting-edge`, `supercharge`,
  `in today's fast-paced world`, "it's not just X, it's Y", three-item slogans everywhere.
- No em dashes in rendered copy. Commas, colons and full stops read more human.
- No "we're excited to announce" and no filler "simply"/"just" before instructions.
- Never imply payments are anonymous or private. Payments settle with the seller's provider; the
  Midnight receipt is the private part.

## Visual system

Tokens live in `packages/ui/src/styles/theme.css`; consumers import
`@veilcommerce/ui/styles.css` after Tailwind.

| Token                                                            | Use                                                        |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| `--header-height` (`h-header`)                                   | Sticky site header                                         |
| `--page-max-width` (`max-w-page`), `--page-gutter` (`px-gutter`) | Page frame                                                 |
| `--elevation-card` (`shadow-card`)                               | Cards, tables, popovers                                    |
| `--elevation-lift` (`shadow-lift`)                               | Sticky summaries, hovered/interactive cards                |
| `variant="testnet"` / `variant="simulation"` badges              | Non-production chains and fake adapters, always with words |
| `bg-primary/10 text-primary`                                     | Soft icon tile in feature cards and empty states           |

Rules:

- One `h1` per page (`PageHeader` handles dashboard pages and breadcrumbs).
- Pages are `max-w-page px-gutter`; cards are `rounded-xl`; inputs/buttons are `rounded-md`.
- Primary action: one per screen area. Destructive actions use `variant="destructive"` and sit
  beside a sentence that says what happens.
- Use `EmptyState` for rows with no data: icon, what will appear, one next step.
- Use `StatusPill` for order/payment/credential/refund and the status pills for store/product.
- Use `Skeleton` for loading, `Spinner`/`Button loading` for pending submits, `Alert` for outcomes.
- Use `Breadcrumbs` on every nested page; the current page is plain text, never a link.
- Dark mode works from tokens only. Never hard-code `white`/`black`; test both palettes.

## Patterns

**Forms** (`FormField` + `Input`/`Select`/`Textarea`)

- Label in the seller's words; helper text says what happens next, not how the code works.
- `required` on the field adds the asterisk; keep native `required` on the control.
- Server actions return field errors; the banner title is "Check the form" or a specific cause.
- Submit buttons: `loading={pending}` and a verb in progress (`Saving…`, `Creating store…`).

**Empty states**

- Title: what's missing (`No stores yet`). Body: one sentence on what will land here. Action: the
  first step. Keep `data-testid` values stable; e2e and unit tests key off them.

**Banners**

- Success after a redirect: `Saved` + what changed (`Your changes are live.`).
- Error: what happened + what to do next. No stack traces, no request ids in the main sentence.

**404s**

- One message for missing/draft/archived, by design (no existence leak). Offer home + dashboard.

## Accessibility checklist

- Skip link in the root layout; `main#main` target.
- Active nav uses `aria-current="page"`.
- Focus visible on every link/button (global `:focus-visible` + component rings).
- `prefers-reduced-motion` disables pulses, spinners and smooth scroll.
- Icon-only controls have `aria-label`; decorative icons are `aria-hidden`.
- Error text uses `role="alert"` and is wired through `aria-describedby`/`aria-invalid`.
- Status never uses colour alone: the pill always carries a word.
- Mobile: header collapses into a native `<details>` menu; tables scroll inside their container.

## Where things live

- Design system: `packages/ui/src/components/*` + `packages/ui/src/styles/theme.css`
- Frame: `apps/web/components/site-header.tsx`, `site-footer.tsx`, `page-header.tsx`
- Pages: `apps/web/app/**` (server components; small client islands only where state is needed)
- Copy constants and route helpers: `apps/web/lib/**/routes.ts`, `apps/web/lib/site.ts`

When you change a visible label, grep `apps/web/e2e` and `apps/web/lib/**/*.test.ts` first: several
tests pin exact headings and button names.

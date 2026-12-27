import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import { ArrowRight, Check, Lock, Store } from 'lucide-react';
import Link from 'next/link';

import { PreAlphaBadge } from '@/components/labels';
import { currentMilestoneLabel, MILESTONES, type MilestoneStatus } from '@/lib/milestones';
import { EXTERNAL_LINKS, SITE_NAME, SITE_TAGLINE } from '@/lib/site';

/** Roadmap card badge per status; the text carries the meaning, the colour only reinforces it. */
const MILESTONE_BADGE: Record<
  MilestoneStatus,
  { variant: 'success' | 'info' | 'outline'; label: string }
> = {
  done: { variant: 'success', label: 'done' },
  'in-progress': { variant: 'info', label: 'in progress' },
  planned: { variant: 'outline', label: 'planned' },
};

const WHAT_IT_DOES: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: 'Branded storefronts for digital products',
    body: 'Merchants publish a store at its own path, upload files such as printable PDFs, and sell them. Buyers get an authenticated download link after payment is verified.',
  },
  {
    title: 'Payments settle with your provider',
    body: 'Buyers pay a USDC invoice issued by the merchant’s own payment provider account. VeilCommerce never holds funds; the provider is the settlement authority.',
  },
  {
    title: 'Privacy-preserving purchase entitlements on Midnight testnet',
    body: 'After a verified payment, an authorized issuer can attest a purchase entitlement on Midnight. A buyer who connects a wallet can later prove “I hold a valid, unrevoked entitlement for this product” without revealing their email, exact price or order history to the verifier.',
  },
];

const WHAT_IT_IS_NOT: readonly string[] = [
  'Not anonymous payments: the USDC transfer happens on a public chain through your provider and is as visible as any other transfer.',
  'Not private payments: Midnight carries the entitlement receipt only. A private receipt does not make the payment private.',
  'Not a bridge, exchange, escrow or custody wallet. No token. No mainnet funds during the pilot.',
  'Not trustless: the merchant and payment service necessarily know their own orders, and the issuer must be trusted to attest only after verified settlement.',
];

export default function HomePage() {
  return (
    <>
      <section className="relative overflow-hidden border-b border-border">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_55%_at_15%_0%,oklch(0.32_0.12_285/0.16),transparent)]"
        />
        <div className="mx-auto grid max-w-page gap-12 px-gutter py-16 sm:py-24 lg:grid-cols-[1.05fr_0.95fr] lg:items-center">
          <div className="flex flex-col items-start gap-5">
            <PreAlphaBadge />
            <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">{SITE_NAME}</h1>
            <p className="max-w-xl text-lg text-muted-foreground sm:text-xl">{SITE_TAGLINE}</p>
            <p className="max-w-xl text-sm text-muted-foreground sm:text-base">
              Upload a PDF, zip, pack or course. Set a price. Share one link. When a buyer pays,
              your provider settles directly into your account and the download link lands in
              their hands.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button asChild size="lg">
                <Link href="/register">
                  Start selling
                  <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link href="/pricing">See pricing</Link>
              </Button>
            </div>
            <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
              <li className="flex items-center gap-1.5">
                <Check aria-hidden="true" className="size-4 text-success" />
                No monthly billing yet
              </li>
              <li className="flex items-center gap-1.5">
                <Check aria-hidden="true" className="size-4 text-success" />
                Files private until paid
              </li>
              <li className="flex items-center gap-1.5">
                <Check aria-hidden="true" className="size-4 text-success" />
                Testnet receipts on Midnight
              </li>
            </ul>
          </div>

          <div className="relative mx-auto w-full max-w-sm" aria-hidden="true">
            <Card className="rotate-1 opacity-80 shadow-lift">
              <CardHeader className="flex-row items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="grid size-8 place-items-center rounded-md bg-muted">
                    <Store className="size-4 text-muted-foreground" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold">Northlight Press</p>
                    <p className="text-xs text-muted-foreground">/s/northlight-press</p>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="h-24 rounded-lg bg-gradient-to-br from-primary/15 via-muted to-muted" />
                <div className="space-y-1">
                  <p className="font-medium">A3 poster pack</p>
                  <p className="text-sm text-muted-foreground">6 print-ready PDFs · $24.00</p>
                </div>
              </CardContent>
            </Card>
            <Card className="-mt-8 ml-8 shadow-lift">
              <CardContent className="space-y-2 py-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Order #8f2c19</p>
                  <Badge variant="success">Paid</Badge>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Lock className="size-3.5" />
                  Download unlocked · receipt ready on Midnight
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      <section aria-labelledby="what-it-does" className="border-t border-border bg-muted/30">
        <div className="mx-auto max-w-page px-gutter py-16">
          <h2 id="what-it-does" className="text-2xl font-semibold tracking-tight">
            What VeilCommerce does
          </h2>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {WHAT_IT_DOES.map((item) => (
              <Card key={item.title}>
                <CardHeader>
                  <CardTitle as="h3">{item.title}</CardTitle>
                </CardHeader>
                <CardContent>
                  <CardDescription className="text-sm leading-relaxed">{item.body}</CardDescription>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      <section aria-labelledby="trust-boundary" className="border-t border-border">
        <div className="mx-auto max-w-page px-gutter py-16">
          <h2 id="trust-boundary" className="text-2xl font-semibold tracking-tight">
            What it is not
          </h2>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            Plain-language trust boundary. We would rather you leave than misunderstand what
            Midnight gives you here.
          </p>
          <ul className="mt-6 grid gap-3 md:grid-cols-2">
            {WHAT_IT_IS_NOT.map((line) => (
              <li
                key={line}
                className="rounded-lg border border-border bg-card p-4 text-sm leading-relaxed text-card-foreground"
              >
                {line}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="roadmap" className="border-t border-border bg-muted/30">
        <div className="mx-auto max-w-page px-gutter py-16">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="roadmap" className="text-2xl font-semibold tracking-tight">
              Build status
            </h2>
            <Badge variant="secondary">{currentMilestoneLabel()}</Badge>
          </div>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            Milestones from the build plan. Planning estimates, not delivery promises. Each gate
            must pass before the next milestone starts.
          </p>
          <ol className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {MILESTONES.map((m) => (
              <li
                key={m.id}
                className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4 text-card-foreground"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-muted-foreground">{m.id}</span>
                  <Badge variant={MILESTONE_BADGE[m.status].variant}>
                    {MILESTONE_BADGE[m.status].label}
                  </Badge>
                </div>
                <h3 className="font-medium">{m.name}</h3>
                <p className="text-sm text-muted-foreground">{m.summary}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </>
  );
}

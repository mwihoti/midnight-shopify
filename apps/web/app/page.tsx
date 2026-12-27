import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import {
  ArrowRight,
  Check,
  Download,
  Lock,
  Receipt,
  ShieldCheck,
  Store,
  Upload,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import type { ComponentType } from 'react';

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

const HOW_IT_WORKS: ReadonlyArray<{ step: string; title: string; body: string }> = [
  {
    step: '1',
    title: 'Create your storefront',
    body: 'Name your shop, pick an accent colour and claim a link like /s/your-shop. It stays a draft until you publish.',
  },
  {
    step: '2',
    title: 'Upload the file and price it',
    body: 'Add a PDF, zip, pack or bundle. We check the bytes match the type you chose, then you publish it to the catalogue.',
  },
  {
    step: '3',
    title: 'Share one link',
    body: 'Buyers check out through your payment provider and download straight away. Every paid order can also get a private Midnight receipt.',
  },
];

const FEATURES: ReadonlyArray<{
  icon: ComponentType<{ className?: string }>;
  title: string;
  body: string;
}> = [
  {
    icon: Store,
    title: 'A storefront that feels like yours',
    body: 'Your name, your description, your accent colour, your support email. One clean catalogue page, no theme builder to fight.',
  },
  {
    icon: Lock,
    title: 'Files stay private until payment clears',
    body: 'Downloads are gated by a fresh single-use link minted after the order is verified. The file never sits on a public URL.',
  },
  {
    icon: Wallet,
    title: 'Payouts go to your wallet or account',
    body: 'Connect a payment provider account per store. Invoices name you as payee, so the money never passes through a platform balance.',
  },
  {
    icon: Receipt,
    title: 'A receipt buyers can prove later',
    body: 'On Midnight testnet, a credential proves “I bought this” without exposing their email, order history or what they paid.',
  },
];

const TRUST_STRIP: ReadonlyArray<{
  icon: ComponentType<{ className?: string }>;
  title: string;
  body: string;
}> = [
  {
    icon: Upload,
    title: 'Upload once',
    body: 'Re-upload a new version without breaking the product link.',
  },
  {
    icon: Download,
    title: 'Download after pay',
    body: 'Single-use links you can refresh from the order page.',
  },
  {
    icon: ShieldCheck,
    title: 'You hold the money',
    body: 'Non-custodial: the provider settles to your account.',
  },
];

const WHAT_IT_IS_NOT: readonly string[] = [
  'Payments are not secret. The transfer goes through your provider and shows up on a public chain like any other.',
  'The receipt is the private part. Midnight proves a purchase happened without listing the buyer’s email, cart or price.',
  'No custody, no token, no bridge. Your provider settles to you directly, and nothing here touches mainnet funds yet.',
  'You still see your orders. The platform is trusted to attach a receipt only after settlement clears.',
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
              your provider settles directly into your account and the download link lands in their
              hands.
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

      <section aria-labelledby="how-it-works" id="how-it-works" className="border-t border-border">
        <div className="mx-auto max-w-page px-gutter py-16">
          <div className="max-w-2xl">
            <h2 id="how-it-works" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              From a file on your laptop to a paid order
            </h2>
            <p className="mt-2 text-muted-foreground">
              Three steps, no plugins, no checkout code to maintain.
            </p>
          </div>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {HOW_IT_WORKS.map((item) => (
              <li
                key={item.step}
                className="relative rounded-xl border border-border bg-card p-6 shadow-card"
              >
                <span className="mb-4 inline-flex size-8 items-center justify-center rounded-full bg-primary font-mono text-sm font-semibold text-primary-foreground">
                  {item.step}
                </span>
                <h3 className="font-semibold tracking-tight">{item.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{item.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="features" className="border-t border-border bg-muted/30">
        <div className="mx-auto max-w-page px-gutter py-16">
          <div className="max-w-2xl">
            <h2 id="features" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              Built for selling files, not everything else
            </h2>
            <p className="mt-2 text-muted-foreground">
              The parts a digital seller actually needs, without a plugin marketplace in between.
            </p>
          </div>
          <div className="mt-8 grid gap-6 md:grid-cols-2">
            {FEATURES.map((item) => {
              const Icon = item.icon;
              return (
                <Card key={item.title} className="h-full">
                  <CardHeader>
                    <span className="mb-1 flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-4" />
                    </span>
                    <CardTitle as="h3" className="text-base">
                      {item.title}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <CardDescription className="leading-relaxed">{item.body}</CardDescription>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      <section aria-label="How the flow works" className="border-t border-border">
        <div className="mx-auto grid max-w-page gap-6 px-gutter py-10 sm:grid-cols-3">
          {TRUST_STRIP.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="flex items-start gap-3">
                <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Icon className="size-4" />
                </span>
                <div>
                  <p className="text-sm font-medium">{item.title}</p>
                  <p className="text-sm text-muted-foreground">{item.body}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="trust-boundary" className="border-t border-border">
        <div className="mx-auto max-w-page px-gutter py-16">
          <div className="max-w-2xl">
            <h2 id="trust-boundary" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              What you get, and what you don&apos;t
            </h2>
            <p className="mt-2 text-muted-foreground">
              Short version: Midnight is where the receipt lives, not where the money moves. Here is
              the line in plain words.
            </p>
          </div>
          <ul className="mt-6 grid gap-3 md:grid-cols-2">
            {WHAT_IT_IS_NOT.map((line) => (
              <li
                key={line}
                className="flex gap-3 rounded-lg border border-border bg-card p-4 text-sm leading-relaxed text-card-foreground shadow-card"
              >
                <Check
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                {line}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="roadmap" className="border-t border-border bg-muted/30">
        <div className="mx-auto max-w-page px-gutter py-16">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="roadmap" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              What&apos;s live today
            </h2>
            <Badge variant="secondary">{currentMilestoneLabel()}</Badge>
          </div>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            Every milestone below is tested before the next one starts. The dashboard, storefront,
            checkout and delivery flow all work end to end today.
          </p>
          <ol className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {MILESTONES.map((m) => (
              <li
                key={m.id}
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-muted-foreground">{m.id}</span>
                  <Badge variant={MILESTONE_BADGE[m.status].variant}>
                    {MILESTONE_BADGE[m.status].label}
                  </Badge>
                </div>
                <h3 className="font-medium tracking-tight">{m.name}</h3>
                <p className="text-sm text-muted-foreground">{m.summary}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="get-started" className="border-t border-border">
        <div className="mx-auto max-w-page px-gutter py-16">
          <div className="flex flex-col items-start gap-6 rounded-2xl border border-border bg-gradient-to-br from-primary/10 via-card to-card p-8 shadow-card sm:p-12 md:flex-row md:items-center md:justify-between">
            <div className="max-w-xl space-y-2">
              <h2 id="get-started" className="text-2xl font-semibold tracking-tight sm:text-3xl">
                Put your first download behind a link
              </h2>
              <p className="text-muted-foreground">
                Create a store, add one file and share the address. It takes a few minutes, and
                there is no billing to cancel while you try it.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button asChild size="lg">
                <Link href="/register">
                  Start selling
                  <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <a href={EXTERNAL_LINKS.midnightDocs} rel="noreferrer" target="_blank">
                  Midnight docs
                </a>
              </Button>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

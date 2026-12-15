import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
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
      <section className="mx-auto flex max-w-page flex-col items-start gap-6 px-gutter py-16 sm:py-24">
        <PreAlphaBadge />
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">{SITE_NAME}</h1>
        <p className="max-w-2xl text-lg text-muted-foreground sm:text-xl">{SITE_TAGLINE}</p>
        <p className="max-w-2xl text-muted-foreground">
          A Shopify-inspired, independent commerce SaaS for digital creators, independent developers
          and Web3 merchants. This deployment is the M1 build: merchant accounts, organisations and
          stores exist; nothing here takes payments, sells products or issues credentials yet.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <Link href="/pricing">See the pricing hypothesis</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/register">Register as a merchant</Link>
          </Button>
          <Button asChild variant="ghost">
            <a href={EXTERNAL_LINKS.midnightDocs} rel="noreferrer" target="_blank">
              Midnight docs
            </a>
          </Button>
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

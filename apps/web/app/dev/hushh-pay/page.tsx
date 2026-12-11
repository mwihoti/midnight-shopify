import { Alert, AlertDescription, AlertTitle, Badge } from '@veilcommerce/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { HushhPayPlayground } from '@/components/hushh-pay-playground';
import { isDeveloperRouteEnabled } from '@/lib/dev-routes';
import { getPublicEnv } from '@/lib/public-env';

export const metadata: Metadata = {
  title: 'Pay with Hushh — developer preview',
  robots: { index: false, follow: false },
};

/**
 * Privacy statement (upstream Hushh README, qualified for this integration: the store server chose the
 * commitment, so it knows which merchant each invoice pays); the island repeats it, the page states it up front.
 */
const PRIVACY = {
  isPrivate: [
    'the merchant identity is not in the tip; this store does know which merchant each invoice pays',
    'the merchant claims with a passport key only they hold; the store never holds it',
  ],
  isPublic: [
    'tips are unshielded NIGHT: buyer wallet, amount and receiving wallet are public',
    'a claim reveals which deposit it spent; names, keys and linked handles are public',
  ],
};

/**
 * Developer-only route: exercises the browser "Pay with Hushh" island against pasted pay instructions.
 * Gated to APP_ENV=local (public and server env must agree); everything else answers 404. Not a checkout:
 * the checkout page itself arrives in M3 and will embed the same island.
 */
export default function HushhPayDevPage() {
  const env = getPublicEnv();
  if (
    !isDeveloperRouteEnabled({
      publicAppEnv: env.NEXT_PUBLIC_APP_ENV,
      serverAppEnv: process.env.APP_ENV,
    })
  ) {
    notFound();
  }

  return (
    <section className="mx-auto max-w-page px-gutter py-12">
      <div className="max-w-3xl space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="simulation" data-testid="developer-preview-badge">
            DEVELOPER PREVIEW
          </Badge>
          <Badge variant="testnet" data-testid="hushh-testnet-badge">
            TESTNET · NIGHT has no monetary value
          </Badge>
          <Badge variant="outline">network: {env.NEXT_PUBLIC_HUSHH_NETWORK}</Badge>
        </div>
        <h1 className="text-3xl font-semibold tracking-tight">Pay with Hushh — island preview</h1>
        <p className="text-muted-foreground">
          Paste the <code>payInstructions</code> JSON of a Hushh invoice (the payments-hushh
          localnet e2e prints one, or load the sample), mount the island, and drive it with a
          Midnight DApp Connector wallet (Lace, 1AM) on <code>{env.NEXT_PUBLIC_HUSHH_NETWORK}</code>
          . The sample points at the upstream localnet addresses and cannot pay anybody; it exists
          to exercise the UI and the WASM bundle in a real browser.
        </p>

        <Alert variant="info" data-testid="hushh-privacy-statement">
          <AlertTitle>What is private and what is not</AlertTitle>
          <AlertDescription>
            <p className="font-medium">Private</p>
            <ul className="list-disc pl-5">
              {PRIVACY.isPrivate.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="mt-2 font-medium">Public</p>
            <ul className="list-disc pl-5">
              {PRIVACY.isPublic.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="mt-2">
              Hushh is an unaudited prototype; NIGHT on preprod / localnet has no monetary value.
              Mainnet is refused everywhere.
            </p>
          </AlertDescription>
        </Alert>
      </div>

      <div className="mt-10 max-w-3xl">
        <HushhPayPlayground zkAssetsBase={env.NEXT_PUBLIC_HUSHH_ZK_ASSETS_BASE} />
      </div>
    </section>
  );
}

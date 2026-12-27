import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@veilcommerce/ui';
import { FileDown } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { DownloadButton } from '@/components/download-button';
import { parseDownloadTokenParam } from '@/lib/downloads/routes';

export const metadata: Metadata = { title: 'Download', robots: { index: false, follow: false } };

/** Never cached: a token is single-use state, never a static address. */
export const dynamic = 'force-dynamic';

interface DownloadPageProps {
  params: Promise<{ token: string }>;
}

/**
 * Signed-download landing page (M4 design, docs/M4_DESIGN.md §5/§8), reached from the buyer order
 * status page's download list and the magic-link delivery e-mail. No `:slug` — the raw token is the
 * whole lookup key at the API too.
 *
 * This page itself never calls the redemption route: `GET /v1/public/downloads/:token` is a
 * single-use capability (the API increments the token's bounded `use_count` as part of the SAME
 * transaction that validates it, with no separate "peek" endpoint), so probing it on every page
 * load — including a buyer simply reloading this confirmation page — would silently spend part of
 * a legitimate token's limited budget before the buyer ever pressed a button. Only a malformed
 * segment (never a value that could be a real token) is rejected here, with the same `notFound()`
 * every other dynamic route in this app uses for a segment that cannot possibly resolve. A token
 * that is well-formed but unknown, expired, exhausted or revoked is indistinguishable from any
 * other failure until the buyer actually presses "Download file" (`components/download-button.tsx`),
 * which is also where that outcome is shown as a plain-language message instead of raw JSON.
 */
export default async function DownloadPage({ params }: DownloadPageProps) {
  const { token: rawToken } = await params;
  const token = parseDownloadTokenParam(rawToken);
  if (token === undefined) notFound();

  return (
    <section className="mx-auto max-w-page space-y-6 px-gutter py-12" data-slot="download-page">
      <div className="space-y-2">
        <span
          aria-hidden="true"
          className="mb-2 grid size-11 place-items-center rounded-xl bg-primary/10 text-primary"
        >
          <FileDown className="size-5" />
        </span>
        <h1 className="text-3xl font-semibold tracking-tight">Download your file</h1>
        <p className="text-muted-foreground">
          Thanks for your order. This link is yours and can be used once.
        </p>
      </div>

      <Card data-slot="download-card">
        <CardHeader>
          <CardTitle as="h2" className="text-lg">
            Ready when you are
          </CardTitle>
          <CardDescription>
            Press the button to start the download. If the link has expired, open your order page
            or email receipt for a fresh one.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DownloadButton token={token} />
        </CardContent>
      </Card>
    </section>
  );
}

import { Badge } from '@veilcommerce/ui';
import Link from 'next/link';

import { describeMidnightNetwork, type PublicEnv } from '@/lib/public-env';
import { EXTERNAL_LINKS, SITE_NAME } from '@/lib/site';

export interface SiteFooterProps {
  env: Pick<PublicEnv, 'NEXT_PUBLIC_APP_ENV' | 'NEXT_PUBLIC_MIDNIGHT_NETWORK_ID'>;
}

export function SiteFooter({ env }: SiteFooterProps) {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-page flex-col gap-4 px-gutter py-8 text-sm text-muted-foreground sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <p>
            <span className="font-medium text-foreground">{SITE_NAME}</span> is a provisional name
            for a pre-alpha project. Nothing on this site handles real money.
          </p>
          <p className="max-w-prose">
            Payments settle with the merchant&apos;s own payment provider. Midnight carries purchase
            entitlements only; it does not hide or process payments.
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <div className="flex flex-wrap gap-2">
            <Badge variant="testnet">{describeMidnightNetwork(env)}</Badge>
            <Badge variant="outline">env: {env.NEXT_PUBLIC_APP_ENV}</Badge>
          </div>
          <nav aria-label="Footer" className="flex gap-4">
            <Link href="/pricing" className="hover:text-foreground">
              Pricing
            </Link>
            <a
              href={EXTERNAL_LINKS.midnightDocs}
              rel="noreferrer"
              target="_blank"
              className="hover:text-foreground"
            >
              Midnight docs
            </a>
          </nav>
        </div>
      </div>
    </footer>
  );
}

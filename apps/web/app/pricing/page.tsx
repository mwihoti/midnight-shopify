import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@veilcommerce/ui';
import type { Metadata } from 'next';

import { PRICING_STATUS_LABEL, PRICING_TIERS, formatMonthlyPrice } from '@/lib/pricing';

export const metadata: Metadata = {
  title: 'Pricing (hypothesis)',
  description:
    'VeilCommerce pricing hypothesis from the build plan. Not implemented; no billing exists yet.',
};

export default function PricingPage() {
  return (
    <section className="mx-auto max-w-page px-gutter py-16">
      <div className="max-w-2xl">
        <Badge variant="warning" data-testid="pricing-status">
          {PRICING_STATUS_LABEL}
        </Badge>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight">Pricing</h1>
        <p className="mt-3 text-lg text-muted-foreground">
          These tiers are a hypothesis we intend to test in merchant interviews before building any
          billing. Nothing on this page can be bought, and the numbers may change or disappear.
        </p>
      </div>

      <Alert variant="warning" className="mt-8">
        <AlertTitle>No billing is implemented</AlertTitle>
        <AlertDescription>
          There is no subscription code, no plan table and no payment flow behind this page. The
          plan says: do not implement billing before testing demand.
        </AlertDescription>
      </Alert>

      <div className="mt-10 grid gap-6 md:grid-cols-3">
        {PRICING_TIERS.map((tier) => (
          <Card key={tier.id} data-testid={`tier-${tier.id}`} className="flex flex-col">
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle as="h2" className="text-xl">
                  {tier.name}
                </CardTitle>
                <Badge variant="outline">{tier.status}</Badge>
              </div>
              <CardDescription>{tier.audience}</CardDescription>
            </CardHeader>
            <CardContent className="flex-1 space-y-4">
              <p>
                <span className="text-3xl font-semibold tracking-tight">
                  {formatMonthlyPrice(tier)}
                </span>
                <span className="text-sm text-muted-foreground"> / month</span>
              </p>
              <p className="text-sm text-muted-foreground">{tier.transactionFee}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {tier.includes.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </CardContent>
            <CardFooter className="text-xs text-muted-foreground">
              Subject to change. Not available for purchase.
            </CardFooter>
          </Card>
        ))}
      </div>

      <p className="mt-10 max-w-2xl text-sm text-muted-foreground">
        Transaction fees would apply only to settled orders, and payments always settle directly
        with the merchant&apos;s own payment provider. VeilCommerce does not hold funds.
      </p>
    </section>
  );
}

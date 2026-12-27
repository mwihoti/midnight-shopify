import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@veilcommerce/ui';
import { Store } from 'lucide-react';
import type { ReactNode } from 'react';

import { PreAlphaBadge } from '@/components/labels';

export interface AuthCardProps {
  title: string;
  description: ReactNode;
  children: ReactNode;
  /** Link to the other auth page ("Already have an account?"). */
  footer: ReactNode;
}

/**
 * Narrow card used by /register and /login. Server component: the forms inside are the client
 * islands. Copy rules (lib/site.ts): payments settle with the merchant's provider; Midnight
 * carries entitlements only; nothing here claims anonymity.
 */
export function AuthCard({ title, description, children, footer }: AuthCardProps) {
  return (
    <section className="mx-auto max-w-page px-gutter py-12 sm:py-20">
      <Card className="mx-auto max-w-md shadow-lift" data-slot="auth-card">
        <CardHeader>
          <span
            aria-hidden="true"
            className="mb-2 grid size-10 place-items-center rounded-xl bg-primary text-primary-foreground shadow-card"
          >
            <Store className="size-5" />
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle as="h1" className="text-2xl">
              {title}
            </CardTitle>
            <PreAlphaBadge />
          </div>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {children}
          <p className="text-sm text-muted-foreground">{footer}</p>
        </CardContent>
      </Card>
    </section>
  );
}

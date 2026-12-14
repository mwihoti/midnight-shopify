import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@veilcommerce/ui';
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
    <section className="mx-auto max-w-page px-gutter py-16">
      <Card className="mx-auto max-w-md" data-slot="auth-card">
        <CardHeader>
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

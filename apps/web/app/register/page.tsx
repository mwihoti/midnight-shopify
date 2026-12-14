import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { AuthCard } from '@/components/auth-card';
import { RegisterForm } from '@/components/auth-forms';
import { DEFAULT_AFTER_LOGIN_PATH, getCurrentUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Register' };

/**
 * Merchant registration (M1 design §5.2): built-in email + password account plus one organisation
 * (ADR-0011). A signed-in visitor is sent to the dashboard instead.
 */
export default async function RegisterPage() {
  if ((await getCurrentUser()) !== null) redirect(DEFAULT_AFTER_LOGIN_PATH);

  return (
    <AuthCard
      title="Create a merchant account"
      description="An email and password account with one organisation that owns your stores. Payments settle with your own payment provider; VeilCommerce never holds funds. Email verification arrives in M4."
      footer={
        <>
          Already registered?{' '}
          <Link
            href="/login"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
          .
        </>
      }
    >
      <RegisterForm />
    </AuthCard>
  );
}

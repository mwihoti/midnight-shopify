import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { AuthCard } from '@/components/auth-card';
import { LoginForm } from '@/components/auth-forms';
import { afterLoginPath, getCurrentUser, safeNextPath } from '@/lib/session';

export const metadata: Metadata = { title: 'Log in' };

interface LoginPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Merchant sign-in (M1 design §5.2). `?next=` is honoured only when `safeNextPath` accepts it
 * (same-origin relative path); a signed-in visitor is sent straight there.
 */
export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { next } = await searchParams;
  const safeNext = safeNextPath(next);
  if ((await getCurrentUser()) !== null) redirect(afterLoginPath(safeNext));

  return (
    <AuthCard
      title="Sign in"
      description="Welcome back. Use the email and password you signed up with. There is no password reset yet, so keep them handy."
      footer={
        <>
          New here?{' '}
          <Link
            href="/register"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Create an account
          </Link>
          .
        </>
      }
    >
      <LoginForm next={safeNext} />
    </AuthCard>
  );
}

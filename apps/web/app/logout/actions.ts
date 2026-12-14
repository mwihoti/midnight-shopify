'use server';

/**
 * Sign-out server action (M1 design §5.2: "/logout is a POST-only server action"). Wired to the
 * `<form action={logoutAction}>` button in the merchant shell; there is no GET page at /logout.
 *
 * `POST /v1/auth/logout` revokes the session row and answers with the cookie cleared
 * (`Max-Age=0`), which `applySetCookies` copies into the response. A 401 means the cookie was
 * already dead (expired, revoked elsewhere): the stale cookie is dropped locally so the browser
 * stops sending it. Either way the visitor lands on the landing page.
 */
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { apiCall, applySetCookies } from '@/lib/api/server';
import { SESSION_COOKIE_NAME } from '@/lib/session';

export async function logoutAction(): Promise<void> {
  const result = await apiCall<void>('/v1/auth/logout', { method: 'POST' });
  await applySetCookies(result.setCookies);
  if (!result.ok && result.status === 401) {
    (await cookies()).delete(SESSION_COOKIE_NAME);
  }
  redirect('/');
}

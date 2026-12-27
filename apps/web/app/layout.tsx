import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';

import './globals.css';

import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import { getPublicEnv } from '@/lib/public-env';
import { SITE_DESCRIPTION, SITE_NAME } from '@/lib/site';
import { THEME_CLASS, THEME_COOKIE, parseTheme } from '@/lib/theme';

// Validated once at module load: a misconfigured NEXT_PUBLIC_* set fails the build/boot with every
// problem listed (plan section 11), instead of rendering a half-configured page.
const env = getPublicEnv();
const isProduction = env.NEXT_PUBLIC_APP_ENV === 'production';

export const metadata: Metadata = {
  metadataBase: new URL(env.NEXT_PUBLIC_APP_BASE_URL),
  title: {
    default: `${SITE_NAME} · Sell digital downloads, paid straight to you`,
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    title: `${SITE_NAME} · Digital storefronts with private receipts`,
    description: SITE_DESCRIPTION,
    url: '/',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${SITE_NAME} · Digital storefronts with private receipts`,
    description: SITE_DESCRIPTION,
  },
  // Index only when this deployment is explicitly marked production.
  robots: isProduction ? undefined : { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0a0a' },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Cookie-backed theme so the server paints the right palette without an inline script
  // (keeps the CSP baseline clean). Reading cookies makes rendering dynamic; fine for M0.
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <html lang="en" className={theme ? THEME_CLASS[theme] : undefined} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col bg-background font-sans text-foreground antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lift focus:ring-2 focus:ring-ring"
        >
          Skip to content
        </a>
        <SiteHeader initialTheme={theme} />
        <main id="main" className="flex-1">
          {children}
        </main>
        <SiteFooter env={env} />
      </body>
    </html>
  );
}

import type { MetadataRoute } from 'next';

import { getPublicEnv } from '@/lib/public-env';

/** Production allows crawling the marketing pages; every other environment stays out of search. */
export default function robots(): MetadataRoute.Robots {
  const env = getPublicEnv();
  if (env.NEXT_PUBLIC_APP_ENV !== 'production') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  const base = env.NEXT_PUBLIC_APP_BASE_URL.replace(/\/+$/u, '');
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/dashboard', '/dev', '/api'],
    },
    sitemap: `${base}/sitemap.xml`,
  };
}

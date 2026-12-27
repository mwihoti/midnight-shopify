import type { MetadataRoute } from 'next';

import { getPublicEnv } from '@/lib/public-env';

const PUBLIC_PATHS: ReadonlyArray<{ path: string; priority: number }> = [
  { path: '/', priority: 1 },
  { path: '/pricing', priority: 0.8 },
  { path: '/register', priority: 0.6 },
  { path: '/login', priority: 0.4 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const base = getPublicEnv().NEXT_PUBLIC_APP_BASE_URL.replace(/\/+$/u, '');
  return PUBLIC_PATHS.map(({ path, priority }) => ({
    url: `${base}${path}`,
    changeFrequency: 'monthly',
    priority,
  }));
}

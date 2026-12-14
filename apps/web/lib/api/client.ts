/**
 * Public base path for API calls made FROM THE BROWSER (M1 design §5.1).
 *
 * M1 pages do not call the API from the browser at all: every read happens in server components
 * and every write in server actions, both through `lib/api/server.ts` (in-process). This helper
 * exists so M2 client islands (cart, checkout polling) agree on one base path. By default that is
 * the same-origin `/api` served by `app/api/[[...path]]/route.ts`; `NEXT_PUBLIC_API_BASE_URL`
 * overrides it for a split deployment (standalone API on another origin, CORS pinned to
 * `APP_BASE_URL`). Browser-safe: reads only a `NEXT_PUBLIC_*` variable.
 */

export const DEFAULT_API_BASE_PATH = '/api';

/**
 * `NEXT_PUBLIC_API_BASE_URL` without a trailing slash, or `/api`. The literal `process.env`
 * expression is what lets Next inline the value into client bundles.
 */
export function apiBasePath(
  configured: string | undefined = process.env.NEXT_PUBLIC_API_BASE_URL,
): string {
  const trimmed = configured?.trim();
  if (trimmed === undefined || trimmed === '') return DEFAULT_API_BASE_PATH;
  return trimmed.replace(/\/+$/, '') || DEFAULT_API_BASE_PATH;
}

/** `apiUrl('/v1/meta')` -> `/api/v1/meta` (or `${NEXT_PUBLIC_API_BASE_URL}/v1/meta`). */
export function apiUrl(path: string, basePath: string = apiBasePath()): string {
  return `${basePath}${path.startsWith('/') ? path : `/${path}`}`;
}

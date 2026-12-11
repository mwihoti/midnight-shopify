/**
 * Security header baseline for apps/web (plan section 9: CSP, secure defaults).
 *
 * Pure functions so `next.config.ts` and the unit tests share one source of truth.
 *
 * M0 decision: the Content-Security-Policy is sent REPORT-ONLY. Next.js emits inline bootstrap
 * scripts and (in dev) relies on eval, so an enforced policy needs per-request nonces via a
 * proxy/middleware. That is scheduled for M6 (pilot hardening); until then the report-only header
 * lets us see what an enforced policy would block without breaking the app.
 */

export interface SecurityHeaderOptions {
  /** `next dev` needs eval + websocket HMR; production does not. */
  isDev: boolean;
  /** Extra origins the browser may call (e.g. the API base URL). */
  connectSources?: readonly string[];
  /**
   * Extra `script-src` keywords for a specific route, e.g. `'wasm-unsafe-eval'` for the page that loads
   * the Midnight WASM island. Only CSP keyword tokens (quoted) are accepted; anything else is ignored.
   */
  scriptSources?: readonly string[];
}

/** `script-src` additions the Hushh island page needs: WebAssembly compilation. */
export const WASM_SCRIPT_SOURCES = ["'wasm-unsafe-eval'"] as const;

const CSP_KEYWORD = /^'[a-z0-9-]+'$/;

export interface HttpHeader {
  key: string;
  value: string;
}

export const CSP_REPORT_ONLY_HEADER = 'Content-Security-Policy-Report-Only';

function origin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

export function buildContentSecurityPolicy(options: SecurityHeaderOptions): string {
  const connect = new Set<string>(["'self'"]);
  for (const source of options.connectSources ?? []) {
    const o = origin(source);
    if (o) connect.add(o);
  }
  if (options.isDev) {
    // Hot module reloading talks to the dev server over websockets.
    connect.add('ws:');
    connect.add('wss:');
  }

  const script = new Set<string>(["'self'", "'unsafe-inline'"]);
  if (options.isDev) script.add("'unsafe-eval'");
  for (const keyword of options.scriptSources ?? []) {
    if (CSP_KEYWORD.test(keyword)) script.add(keyword);
  }

  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    // 'unsafe-inline' is required by Next's bootstrap script until nonces land (M6).
    ['script-src', [...script]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', [...connect]],
    ['frame-ancestors', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['object-src', ["'none'"]],
  ];

  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

export function buildSecurityHeaders(options: SecurityHeaderOptions): HttpHeader[] {
  const headers: HttpHeader[] = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-DNS-Prefetch-Control', value: 'off' },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    },
    { key: CSP_REPORT_ONLY_HEADER, value: buildContentSecurityPolicy(options) },
  ];

  if (!options.isDev) {
    // Only meaningful over TLS; browsers ignore it on http://localhost anyway.
    headers.push({
      key: 'Strict-Transport-Security',
      value: 'max-age=63072000; includeSubDomains',
    });
  }

  return headers;
}

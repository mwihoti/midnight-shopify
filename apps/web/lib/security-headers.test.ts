import { describe, expect, it } from 'vitest';

import {
  CSP_REPORT_ONLY_HEADER,
  WASM_SCRIPT_SOURCES,
  buildContentSecurityPolicy,
  buildSecurityHeaders,
} from './security-headers';

describe('security headers', () => {
  it('sends CSP as report-only in M0 and never as an enforced policy', () => {
    const keys = buildSecurityHeaders({ isDev: false }).map((h) => h.key);
    expect(keys).toContain(CSP_REPORT_ONLY_HEADER);
    expect(keys).not.toContain('Content-Security-Policy');
  });

  it('includes the baseline hardening headers', () => {
    const headers = Object.fromEntries(
      buildSecurityHeaders({ isDev: false }).map((h) => [h.key, h.value]),
    );
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['Strict-Transport-Security']).toMatch(/max-age=\d+/);
  });

  it('omits HSTS and allows eval + websockets only in dev', () => {
    const dev = buildSecurityHeaders({ isDev: true });
    expect(dev.find((h) => h.key === 'Strict-Transport-Security')).toBeUndefined();
    expect(buildContentSecurityPolicy({ isDev: true })).toMatch(/'unsafe-eval'/);
    expect(buildContentSecurityPolicy({ isDev: true })).toMatch(/connect-src [^;]*ws:/);
    expect(buildContentSecurityPolicy({ isDev: false })).not.toMatch(/'unsafe-eval'|ws:/);
  });

  it('adds only the origin of connect sources and ignores garbage', () => {
    const csp = buildContentSecurityPolicy({
      isDev: false,
      connectSources: ['http://localhost:4000/v1/health', 'not a url'],
    });
    expect(csp).toMatch(/connect-src 'self' http:\/\/localhost:4000(;|$)/);
  });

  it('adds route-specific script-src keywords (wasm) and ignores non-keywords', () => {
    const base = buildContentSecurityPolicy({ isDev: false });
    expect(base).not.toContain("'wasm-unsafe-eval'");
    const wasm = buildContentSecurityPolicy({
      isDev: false,
      scriptSources: [...WASM_SCRIPT_SOURCES, 'https://evil.example', "'unsafe-eval'"],
    });
    expect(wasm).toMatch(/script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' 'unsafe-eval'(;|$)/);
    expect(wasm).not.toContain('evil.example');
    // Still report-only, still the same baseline otherwise.
    const keys = buildSecurityHeaders({ isDev: false, scriptSources: WASM_SCRIPT_SOURCES }).map(
      (h) => h.key,
    );
    expect(keys).toContain(CSP_REPORT_ONLY_HEADER);
    expect(keys).not.toContain('Content-Security-Policy');
  });

  it('forbids framing, plugins and foreign form targets', () => {
    const csp = buildContentSecurityPolicy({ isDev: false });
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("base-uri 'self'");
  });
});

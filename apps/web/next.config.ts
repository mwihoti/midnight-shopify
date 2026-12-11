import type { NextConfig } from 'next';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { WASM_SCRIPT_SOURCES, buildSecurityHeaders } from './lib/security-headers';
import { applyVercelDefaults } from './lib/vercel-env';

/**
 * Load the repo-root `.env` (the single env file for the whole monorepo, see .env.example) into
 * process.env before Next reads NEXT_PUBLIC_* for inlining. Uses Node's built-in parser
 * (Node >= 20.12); existing process variables win, matching dotenv semantics. Next's own
 * `apps/web/.env*` loading still applies on top for app-local overrides.
 */
function loadRootEnv(): void {
  const rootEnv = resolve(import.meta.dirname, '../../.env');
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
}
loadRootEnv();

/**
 * Vercel has no `.env`; derive the public base URL from the deployment URL and default the app
 * environment to `sandbox` (public URL => developer routes off). Project-level variables win.
 * See lib/vercel-env.ts and RUNBOOK §10.
 */
const vercelDefaults = applyVercelDefaults(process.env);
if (vercelDefaults.length > 0) {
  console.log(`next.config: Vercel build, defaulted ${vercelDefaults.join(', ')} (RUNBOOK §10)`);
}

const isDev = process.env.NODE_ENV !== 'production';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `next dev` would otherwise write an AGENTS.md into apps/web on every start; keep the tree
  // deterministic (repo guidance lives in README.md / CONTRIBUTING.md).
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  // Workspace packages are consumed as TypeScript source (exports -> ./src/index.ts).
  transpilePackages: [
    '@veilcommerce/ui',
    '@veilcommerce/shared',
    '@veilcommerce/config',
    '@veilcommerce/commerce',
    '@veilcommerce/payments',
  ],
  typescript: {
    // Turbopack reads this tsconfig to resolve modules. It only applies TypeScript's `.js` -> `.ts`
    // extension rewrite (which every @veilcommerce/* library relies on) under moduleResolution
    // nodenext, so Turbopack gets a NodeNext variant of ./tsconfig.json. See that file's comment.
    tsconfigPath: 'tsconfig.turbopack.json',
    // The type gate is `pnpm typecheck` (tsc -p tsconfig.json, Bundler resolution, run in CI
    // before any build). Next's inline check would use the NodeNext variant, where `next/link`
    // and `next/headers` cannot be resolved in an ESM package, so it is disabled here.
    ignoreBuildErrors: true,
  },
  async headers() {
    const connectSources = [process.env.NEXT_PUBLIC_API_BASE_URL].filter(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );
    // The Hushh island talks to the buyer's wallet-reported indexer and (fallback prover) a local proof
    // server; on a localnet those are the compose ports. Preprod endpoints come from the wallet at runtime
    // and are unknown here, so the (report-only) policy lists only what we can name.
    const hushhConnectSources = [
      ...connectSources,
      'http://localhost:8088',
      'ws://localhost:8088',
      'http://127.0.0.1:8088',
      'ws://127.0.0.1:8088',
      'http://localhost:6300',
      'http://127.0.0.1:6300',
    ];
    return [
      {
        source: '/(.*)',
        headers: buildSecurityHeaders({ isDev, connectSources }),
      },
      {
        // Per-route widening: WebAssembly compilation only where the island runs. When several sources
        // match, Next applies the later entry's headers over the earlier one (same key wins last).
        source: '/dev/hushh-pay',
        headers: buildSecurityHeaders({
          isDev,
          connectSources: hushhConnectSources,
          scriptSources: WASM_SCRIPT_SOURCES,
        }),
      },
    ];
  },
};

export default nextConfig;

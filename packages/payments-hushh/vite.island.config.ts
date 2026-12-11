// Vite build of the browser "Pay with Hushh" island (src/island/index.ts).
//
//   pnpm --filter @veilcommerce/payments-hushh build:island   -> dist/island/hushh-pay.js (+ assets/*.wasm)
//
// Why a separate bundle: the Midnight packages (@midnightntwrk/ledger-v9, @midnightntwrk/onchain-runtime-v4
// behind @midnight-ntwrk/compact-runtime 0.21.0) ship wasm-pack "bundler" modules (`import * as wasm from
// './x_bg.wasm'` + top-level `__wbindgen_start()`), which Next.js 16 / Turbopack has no supported recipe for
// (docs/spikes/midnight-research.md section 8). apps/web copies dist/island/* to public/hushh/ and imports
// /hushh/hushh-pay.js at runtime, so the Next bundle never sees this graph.
//
// WASM loading: vite-plugin-wasm rewrites the ESM WASM imports into `WebAssembly.instantiate` calls that fetch
// the .wasm files emitted next to the bundle (assets/*.wasm, resolved relative to import.meta.url because
// `base` is './'). This is deliberately NOT `build.lib`: library mode inlines every asset as base64 (the two
// ledger WASM files would become ~14 MB of JS each); a plain JS-entry build keeps them as fetchable assets
// (`assetsInlineLimit: 0`). The top-level await those packages rely on is kept as-is: `build.target =
// 'esnext'` (Chromium 89+, Firefox 89+, Safari 15+), so vite-plugin-top-level-await is not needed.
//
// Ledger v8: @midnightntwrk/midnight-js-protocol 5 loads its ledger-v8 era lazily (`import('../v8.js')`),
// only when it meets a v8-tagged payload, which cannot happen on the Ledger 9.1 networks Hushh runs on. With
// `preserveEntrySignatures: 'strict'` rolldown keeps that lazy chunk (chunks/v8-*.js + the ledger-v8 /
// onchain-runtime-v3 WASM, ~12 MB on disk in public/hushh) but a v9 deposit never fetches it; the browser
// downloads hushh-pay.js + the providers/pay chunks + ledger-v9 (10.8 MB) + onchain-runtime-v4 (1.6 MB).
// `pruneUnreferencedWasm` removes any .wasm no chunk refers to (relevant when rolldown does drop the import).
import { fileURLToPath } from 'node:url';

import { defineConfig, type Plugin } from 'vite';
import wasmPlugin from 'vite-plugin-wasm';

// vite-plugin-wasm ships CommonJS typings (`export default function wasm(): any`); under NodeNext the
// default import is typed as the module namespace, so narrow it to the factory it is at runtime.
const wasm = wasmPlugin as unknown as () => Plugin;

function pruneUnreferencedWasm(): Plugin {
  return {
    name: 'veilcommerce:prune-unreferenced-wasm',
    generateBundle(_options, bundle) {
      const code = Object.values(bundle)
        .filter((item) => item.type === 'chunk')
        .map((chunk) => chunk.code)
        .join('\n');
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && fileName.endsWith('.wasm') && !code.includes(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [wasm(), pruneUnreferencedWasm()],
  base: './',
  define: {
    // The browser has no `process`; pin the one env read the dependency graph makes.
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  resolve: {
    alias: {
      // @subsquid/scale-codec (via @midnightntwrk/wallet-sdk-address-format) imports Node's `assert`;
      // Vite would externalize it to a module that throws on use.
      assert: fileURLToPath(new URL('./src/island/shims/assert.ts', import.meta.url)),
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist/island',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: 'src/island/index.ts',
      // App builds drop entry exports by default (the entry is assumed to be run, not imported); the host
      // imports `mountHushhPay` from this file, so keep the entry's export signature intact.
      preserveEntrySignatures: 'strict',
      output: {
        format: 'es',
        entryFileNames: 'hushh-pay.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});

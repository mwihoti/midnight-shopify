// Vite build of the buyer credential panel (src/island/index.ts).
//
//   pnpm --filter @veilcommerce/midnight-credentials build:island   -> dist/island/credential-panel.js
//
// Why a separate bundle: the Midnight.js 6 packages and the ledger/onchain-runtime WASM are wasm-pack "bundler"
// modules that Next.js has no supported recipe for (see docs/spikes/midnight-research.md). apps/web publishes
// dist/island/* and imports it at runtime. The build mirrors packages/payments-hushh/vite.island.config.ts:
// WASM is fetched as separate assets, the lazy ledger-v8 era is pruned when unused, and the entry keeps its
// export signature.
import { fileURLToPath } from 'node:url';

import { defineConfig, type Plugin } from 'vite';
import wasmPlugin from 'vite-plugin-wasm';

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
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  resolve: {
    alias: {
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
      preserveEntrySignatures: 'strict',
      output: {
        format: 'es',
        entryFileNames: 'credential-panel.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});

#!/usr/bin/env node
/**
 * Build a runnable `dist/index.js` for a node app (apps/api, apps/worker, apps/privacy-issuer).
 *
 * Why a bundler and not `tsc`: the `@veilcommerce/*` libraries are consumed as TypeScript source
 * (`exports -> ./src/index.ts`) so `pnpm dev` / `vitest` / Next need no build step. Plain `tsc`
 * output therefore imported `.ts` files at runtime and `node dist/index.js` failed with
 * ERR_MODULE_NOT_FOUND. esbuild inlines the workspace libraries into one ESM file and leaves every
 * third-party package external, so the artefact runs with `node dist/index.js` and the app's own
 * `node_modules` (what `pnpm deploy --filter <app>` produces for the M6 Docker images).
 *
 * Rule enforced here: every third-party package the bundle imports (directly or through an inlined
 * workspace library) must be declared in the app's `dependencies`. pnpm's strict `node_modules`
 * only contains declared dependencies, so an undeclared one would resolve at build time (through
 * `packages/<lib>/node_modules`) and fail at runtime. The build fails with the exact manifest line
 * to add instead.
 *
 * Caveats for inlined code: `import.meta.dirname` / `import.meta.url` now point at
 * `<app>/dist`, not `packages/<lib>/src`. Workspace code that locates files relative to itself
 * (e.g. `MIGRATIONS_FOLDER` in @veilcommerce/db) is therefore only valid when run from its own
 * package (`pnpm db:migrate`), never from an app bundle. The entrypoints resolve the repo-root
 * `.env` and their `package.json` one directory up, which holds for both `src/` and `dist/`.
 *
 * Usage (from the app directory, see each package.json `build` script):
 *   node ../../scripts/bundle-node-app.mjs [--entry src/index.ts] [--outfile dist/index.js]
 */
import { readFileSync, rmSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const WORKSPACE_SCOPE = '@veilcommerce/';
const NODE_TARGET = 'node22'; // package.json engines: >=22
const REPO_ROOT = resolve(import.meta.dirname, '..');

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? fallback : process.argv[index + 1];
}

const appDir = process.cwd();
const entry = resolve(appDir, argValue('--entry', 'src/index.ts'));
const outfile = resolve(appDir, argValue('--outfile', 'dist/index.js'));

const manifest = JSON.parse(readFileSync(resolve(appDir, 'package.json'), 'utf8'));

// esbuild is a devDependency of each app (not of the root), so resolve it from the app directory.
const appRequire = createRequire(resolve(appDir, 'package.json'));
let esbuildPath;
try {
  esbuildPath = appRequire.resolve('esbuild');
} catch {
  console.error(
    `[bundle-node-app] ${manifest.name}: esbuild is not installed for this package; add it to devDependencies and run pnpm install.`,
  );
  process.exit(1);
}
const { build } = await import(pathToFileURL(esbuildPath).href);
const declared = new Set(
  Object.keys(manifest.dependencies ?? {}).filter((name) => !name.startsWith(WORKSPACE_SCOPE)),
);
const builtins = new Set(builtinModules);

/** `@scope/name/sub/path` -> `@scope/name`; `name/sub` -> `name`. */
function packageName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

const inlined = new Set();
const externals = new Set();
const undeclared = new Map(); // package -> Set<importer>

const resolveExternals = {
  name: 'veilcommerce-externals',
  setup(pluginBuild) {
    // Bare specifiers only (not './x', '../x', '/abs'); the entry point is passed as a path.
    pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point') return undefined;
      const specifier = args.path;
      if (specifier.startsWith('node:') || builtins.has(packageName(specifier))) {
        return { path: specifier, external: true };
      }
      if (specifier.startsWith(WORKSPACE_SCOPE)) {
        inlined.add(packageName(specifier));
        return undefined; // let esbuild follow the package `exports` to the TypeScript source
      }
      const name = packageName(specifier);
      if (declared.has(name)) {
        externals.add(name);
        return { path: specifier, external: true };
      }
      const importer = relative(appDir, args.importer) || '(entry)';
      if (!undeclared.has(name)) undeclared.set(name, new Set());
      undeclared.get(name).add(importer);
      return {
        errors: [
          {
            text:
              `"${name}" is imported by ${importer} but is not in ${manifest.name} dependencies; ` +
              `it would not resolve from dist/ at runtime. Add it to ${relative(REPO_ROOT, resolve(appDir, 'package.json'))} ` +
              `with the exact version used by the workspace library that imports it.`,
          },
        ],
      };
    });
  },
};

rmSync(dirname(outfile), { recursive: true, force: true });

try {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: NODE_TARGET,
    sourcemap: true,
    sourcesContent: false,
    legalComments: 'none',
    logLevel: 'warning',
    plugins: [resolveExternals],
  });
} catch (error) {
  // esbuild already printed the plugin errors above.
  if (undeclared.size > 0) {
    console.error(
      `[bundle-node-app] ${manifest.name}: ${undeclared.size} undeclared runtime dependenc${undeclared.size === 1 ? 'y' : 'ies'}: ${[...undeclared.keys()].join(', ')}`,
    );
  } else {
    console.error(`[bundle-node-app] ${manifest.name}: build failed`, error?.message ?? error);
  }
  process.exit(1);
}

console.log(
  `[bundle-node-app] ${manifest.name} -> ${relative(appDir, outfile)} (esm, ${NODE_TARGET}); ` +
    `inlined ${[...inlined].sort().join(', ') || '(no workspace packages)'}; ` +
    `external ${externals.size} declared package(s). Run with: node ${relative(appDir, outfile)}`,
);

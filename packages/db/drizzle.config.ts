import { resolve } from 'node:path';

import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

// drizzle-kit `generate` is offline; `migrate`/`studio` use DATABASE_URL from the repo-root .env.
// drizzle-kit loads this file as CJS, where import.meta.dirname is undefined; pnpm runs the
// package scripts from packages/db, so fall back to cwd.
const here = typeof import.meta.dirname === 'string' ? import.meta.dirname : process.cwd();
loadDotenv({ path: resolve(here, '../../.env'), quiet: true });

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      'postgres://veilcommerce:veilcommerce@localhost:5432/veilcommerce',
  },
});

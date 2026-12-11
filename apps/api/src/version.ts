import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { name: string; version: string };

export const SERVICE_NAME = 'api' as const;
export const SERVICE_VERSION: string = pkg.version;

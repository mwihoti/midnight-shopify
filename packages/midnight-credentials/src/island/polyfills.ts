// Browser globals some Midnight packages still expect. Imported first by index.ts so it runs before any of
// them evaluates. `Buffer` comes from the `buffer` npm package (the same one midnight-js-utils imports).
import { Buffer } from 'buffer';

const g = globalThis as { Buffer?: unknown };
if (g.Buffer === undefined) g.Buffer = Buffer;

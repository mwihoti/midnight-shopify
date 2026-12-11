/**
 * pino logger with redaction of connection strings, secrets and buyer PII (plan section 9:
 * "redact logs", "track audit events without copying sensitive payloads").
 */
import { SERVER_ONLY_KEYS } from '@veilcommerce/config';
import { pino, type Logger } from 'pino';

export const REDACT_PATHS: readonly string[] = [
  ...SERVER_ONLY_KEYS,
  ...SERVER_ONLY_KEYS.map((key) => `*.${key}`),
  'email',
  '*.email',
  'customerEmail',
  '*.customerEmail',
  'token',
  '*.token',
  'magicLink',
  '*.magicLink',
  'signedUrl',
  '*.signedUrl',
  'authorization',
  '*.authorization',
  'password',
  '*.password',
  'seed',
  '*.seed',
  'mnemonic',
  '*.mnemonic',
];

export interface LoggerOptions {
  level: string;
  pretty: boolean;
}

export function createLogger(options: LoggerOptions): Logger {
  return pino({
    name: 'veilcommerce-worker',
    level: options.level,
    redact: { paths: [...REDACT_PATHS], censor: '[redacted]' },
    ...(options.pretty
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  });
}

export type { Logger };

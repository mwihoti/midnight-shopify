/**
 * `http` adapter (M4 design, docs/M4_DESIGN.md §7, §1 live-exercise gap): a real implementation
 * against the documented Resend API (https://resend.com/docs/api-reference/emails/send-email) -
 * `POST {apiBaseUrl}/emails`, `Authorization: Bearer <EMAIL_API_KEY>`, JSON body. Implemented
 * fully and correctly against the documented contract; never exercised against a live key in this
 * environment (no sandbox `EMAIL_API_KEY` - the same OWNER-BLOCKED gap `request-network` and
 * `onchain-watcher` carry in `@veilcommerce/payments`, docs/M3_DESIGN.md §1).
 */
import { AppError } from '@veilcommerce/shared';

import type { EmailAdapter, EmailMessage, SendResult } from './adapter.js';

export const DEFAULT_HTTP_EMAIL_API_BASE_URL = 'https://api.resend.com';

export interface HttpEmailAdapterOptions {
  /** `EMAIL_API_KEY`. Secret: never log it. */
  apiKey: string;
  /** `EMAIL_FROM`. */
  from: string;
  apiBaseUrl?: string | undefined;
  /** Injected for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch | undefined;
}

interface ResendResponse {
  id?: string;
}

export function createHttpEmailAdapter(options: HttpEmailAdapterOptions): EmailAdapter {
  if (options.apiKey.trim().length === 0) {
    throw new AppError('VALIDATION_FAILED', 'createHttpEmailAdapter: apiKey is required');
  }
  if (options.from.trim().length === 0) {
    throw new AppError('VALIDATION_FAILED', 'createHttpEmailAdapter: from is required');
  }
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_HTTP_EMAIL_API_BASE_URL).replace(/\/+$/, '');
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw new AppError(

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
      'UPSTREAM_UNAVAILABLE',
      'no fetch implementation is available for the http email adapter',
    );
  }

  async function send(message: EmailMessage): Promise<SendResult> {
    let response: Response;
    try {
      response = await doFetch(`${apiBaseUrl}/emails`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          ...(message.html === undefined ? {} : { html: message.html }),
        }),
      });
    } catch (cause) {
      // Never put the recipient or the key in the message.
      throw new AppError('UPSTREAM_UNAVAILABLE', 'email provider request failed', { cause });
    }
    if (!response.ok) {
      throw new AppError(
        'UPSTREAM_UNAVAILABLE',
        `email provider responded with status ${response.status}`,
      );
    }
    const body = (await response.json().catch(() => ({}))) as ResendResponse;
    return { provider: 'http', providerMessageId: body.id };
  }

  return { provider: 'http', isSimulation: false, send };
}

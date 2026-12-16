/**
 * Email adapter contract (M4 design, docs/M4_DESIGN.md §7). Mirrors `@veilcommerce/payments`'
 * `PaymentAdapter` shape, minus the per-merchant-account resolution: there is exactly one
 * platform-wide sender configuration (`EMAIL_API_KEY`/`EMAIL_FROM`), never a merchant-owned one.
 *
 * Messages carry only what the caller already resolved server-side (a receipt, a set of magic
 * links). No adapter implementation may persist a message, and no queue payload may carry one
 * either (`apps/worker/src/jobs/delivery.ts`'s own rule) - a leaked queue dump or log line must
 * expose nothing personal.
 */

export type EmailProviderId = 'fake' | 'http';

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string | undefined;
}

export interface SendResult {
  readonly provider: EmailProviderId;
  /** Provider's own message id, when it returns one. Never logged alongside the recipient. */
  readonly providerMessageId?: string | undefined;
}

export interface EmailAdapter {
  readonly provider: EmailProviderId;
  /** True only for the simulation adapter; callers must never present a fake send as delivered. */
  readonly isSimulation: boolean;
  send(message: EmailMessage): Promise<SendResult>;
}

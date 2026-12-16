/**
 * Email adapter resolution (M4 design, docs/M4_DESIGN.md §7). Unlike `@veilcommerce/payments`'
 * per-merchant-account resolution (`apps/api/src/payments.ts`), there is exactly one platform-wide
 * sender configuration, so this is a plain switch on `EMAIL_PROVIDER` - kept in `apps/worker`
 * rather than `@veilcommerce/email` itself because it only ever needs process env.
 */
import type { ServerEnv } from '@veilcommerce/config';
import {
  createFakeEmailAdapter,
  createHttpEmailAdapter,
  type EmailAdapter,
} from '@veilcommerce/email';

export function resolveEmailAdapter(
  env: Pick<ServerEnv, 'EMAIL_PROVIDER' | 'EMAIL_API_KEY' | 'EMAIL_FROM' | 'APP_ENV' | 'NODE_ENV'>,
): EmailAdapter {
  if (env.EMAIL_PROVIDER === 'fake') {
    return createFakeEmailAdapter({ appEnv: env.APP_ENV, nodeEnv: env.NODE_ENV });
  }
  return createHttpEmailAdapter({ apiKey: env.EMAIL_API_KEY, from: env.EMAIL_FROM });
}

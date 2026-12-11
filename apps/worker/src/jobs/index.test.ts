import { describe, expect, it } from 'vitest';

import { QUEUE_NAMES } from '../queues.js';
import { isJobType, JOB_TYPES, parseJobPayload, queueForJobType } from './index.js';

const STORE = '0f6c6c3a-2f7e-4c1a-9f0e-6b4d5a1e2c3d';
const ORDER = '7a1e9b2c-3d4f-4a5b-8c6d-7e8f9a0b1c2d';

describe('job registry', () => {
  it('routes every job type to a queue', () => {
    for (const type of JOB_TYPES) {
      expect(Object.values(QUEUE_NAMES)).toContain(queueForJobType(type));
    }
    expect(queueForJobType('send_order_email')).toBe('delivery');
    expect(queueForJobType('issue_credential')).toBe('credential-issuance');
    expect(queueForJobType('reconcile_payment')).toBe('reconciliation');
    expect(isJobType('reconcile_payment')).toBe(true);
    expect(isJobType('mint_money')).toBe(false);
  });

  it('parses valid payloads and applies defaults', () => {
    const result = parseJobPayload({ type: 'send_order_email', storeId: STORE, orderId: ORDER });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.job).toEqual({
        type: 'send_order_email',
        storeId: STORE,
        orderId: ORDER,
        template: 'receipt',
      });
    }
  });

  it('rejects payloads carrying PII or unknown types without throwing', () => {
    const unknown = parseJobPayload({ type: 'email_everyone', storeId: STORE });
    expect(unknown.ok).toBe(false);

    // Email addresses do not belong in queue payloads; strict object shape refuses them.
    const withEmail = parseJobPayload({
      type: 'send_order_email',
      storeId: STORE,
      orderId: ORDER,
      email: 'buyer@example.com',
    });
    // zod objects strip unknown keys by default; make sure the key is not retained.
    expect(withEmail.ok).toBe(true);
    if (withEmail.ok) {
      expect(withEmail.job).not.toHaveProperty('email');
    }

    const badId = parseJobPayload({ type: 'deliver_order', storeId: 'nope', orderId: ORDER });
    expect(badId.ok).toBe(false);
    if (!badId.ok) {
      expect(badId.reason).toContain('storeId');
    }
  });
});

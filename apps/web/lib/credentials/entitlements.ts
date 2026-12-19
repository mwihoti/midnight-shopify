import { uuidSchema } from '@veilcommerce/shared';
import { z } from 'zod';

const checkoutEntitlementsSchema = z.object({
  entitlements: z.array(z.object({ id: uuidSchema })),
});

/**
 * Entitlement ids a buyer can claim a privacy credential for, read from the order DTO. The checkout DTO
 * does not carry them yet, so for today's orders this is empty and the credential section stays hidden.
 */
export function digitalEntitlementIds(order: unknown): string[] {
  const parsed = checkoutEntitlementsSchema.safeParse(order);
  return parsed.success ? parsed.data.entitlements.map((entitlement) => entitlement.id) : [];
}

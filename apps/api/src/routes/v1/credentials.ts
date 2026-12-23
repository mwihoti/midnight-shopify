/**
 * Buyer-facing Midnight privacy credential routes (M5 design, docs/M5_DESIGN.md §5-§6).
 *
 *   GET  /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential
 *   POST /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim-challenges
 *   POST /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim
 *   POST /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-challenges
 *   GET  /public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-challenges/:challengeId
 *
 * Nested under the order path so the order id remains the capability every other buyer-facing
 * route relies on (docs/M3_DESIGN.md §10 deviation 7). Every entitlement-level failure (unknown
 * store, order, foreign or non-active entitlement, no credential, unknown challenge) answers the
 * SAME 404, exactly like `routes/v1/downloads.ts`.
 *
 * Holder binding: the claim carries an ed25519 public key and a signature over the entitlement id,
 * the commitment AND a server-issued one-time claim challenge (`claimMessage` v2, THREAT_MODEL
 * T11); the client fetches the challenge from `credential-claim-challenges` first. The platform
 * stores only the public key. The first claim wins; any later claim with a different commitment or
 * holder key is a conflict. A missing, expired or already-spent challenge is one uniform 400.
 *
 * Verification: a challenge is settled from the chain, never from the buyer's client. `verified`
 * means the contract's public `fulfilled` set holds `proofRecord(challenge, scope, entitlementId)`.
 */
import { randomBytes } from 'node:crypto';

import {
  type CredentialChallengeRow,
  credentialChallengesRepository,
  credentialClaimChallengesRepository,
  entitlementsRepository,
  type ServiceScope,
  ordersRepository,
  privacyCredentialsRepository,
  withServiceScope,
} from '@veilcommerce/db';
import { endpointsFromEnv } from '@veilcommerce/midnight';
import { isProofFulfilled } from '@veilcommerce/midnight/chain-read';
import {
  bytesToHex,
  entitlementIdBytes,
  hexToBytes,
  proofRecordFor,
  storeScope,
  verifyClaimSignature,
} from '@veilcommerce/midnight/credential';
import type { ApiEnv } from '@veilcommerce/config';
import { AppError, uuidSchema } from '@veilcommerce/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import {
  claimChallengeDtoSchema,
  credentialChallengeDtoSchema,
  credentialChallengeStatusDtoSchema,
  credentialDescriptorDtoSchema,
  privacyCredentialDtoSchema,
  toPrivacyCredentialDto,
} from '../../lib/dto.js';
import { resolvePublishedStore } from './public-catalog.js';

const CHALLENGE_TTL_MS = 15 * 60 * 1000;
const CHALLENGE_EPOCH = 1;
/** Claim nonces are fetched and signed in one breath by the island; 10 minutes is already generous. */
const CLAIM_CHALLENGE_TTL_MS = 10 * 60 * 1000;

/**
 * Anonymous-route abuse guards (THREAT_MODEL T19, deferred to M6): claim and challenge creation
 * each write rows under the order-id capability alone, so both get their own bucket well below the
 * global ceiling. A buyer claims an entitlement once and opens one challenge per proof, so 10/min
 * per client IP never touches a human. The status GET deliberately stays on the global limit: the
 * panel polls it every 3 s while a devnet proof settles, so a few concurrent panels legitimately
 * approach 60/min. `max` is a function for the same reason as `CHECKOUT_RATE_LIMIT` (checkout.ts):
 * a per-route `config` opens an independent bucket the integration suites' instance-level override
 * cannot raise, so tests relax it via `NODE_ENV === 'test'` instead.
 */
export const CREDENTIAL_WRITE_RATE_LIMIT = {
  max: (request: FastifyRequest) => (request.server.env.NODE_ENV === 'test' ? 10_000 : 10),
  timeWindow: '1 minute',
} as const;

const credentialParamsSchema = z.object({
  slug: z.string().min(1).max(128),
  orderId: uuidSchema,
  entitlementId: uuidSchema,
});

const challengeParamsSchema = credentialParamsSchema.extend({
  challengeId: uuidSchema,
});

const claimBodySchema = z.object({
  /** 32-byte commitment, hex-encoded, with or without a 0x prefix. */
  commitment: z
    .string()
    .trim()
    .regex(/^(?:0x)?[0-9a-f]{64}$/i, 'commitment must be a 32-byte (64 hex character) string'),
  holderPublicKey: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/i, 'holderPublicKey must be a 32-byte (64 hex character) string'),
  signature: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{128}$/i, 'signature must be a 64-byte (128 hex character) string'),
  /** The server-issued one-time nonce from `credential-claim-challenges` (T11). */
  challenge: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/i, 'challenge must be a 32-byte (64 hex character) string'),
});

function credentialNotFound(): AppError {
  return new AppError('NOT_FOUND', 'entitlement not found');
}

function unavailable(message: string): AppError {
  return new AppError('UPSTREAM_UNAVAILABLE', message);
}

/** The buyer's entitlement, provided it belongs to this order and is active. */
async function findBuyerEntitlement(
  scope: ServiceScope,
  storeId: string,
  orderId: string,
  entitlementId: string,
) {
  const order = await ordersRepository.getPublic(scope, storeId, orderId);
  if (!order) return null;
  const items = await ordersRepository.getItemsForOrder(scope, order.id, storeId);
  const entitlements = await entitlementsRepository.listByOrderItemIds(
    scope,
    storeId,
    items.map((item) => item.id),
  );
  const entitlement = entitlements.find((item) => item.id === entitlementId);
  if (!entitlement || entitlement.state !== 'active') return null;
  return entitlement;
}

function midnightEnv(env: ApiEnv): Record<string, string | undefined> {
  return {
    MIDNIGHT_NETWORK_ID: env.MIDNIGHT_NETWORK_ID,
    MIDNIGHT_INDEXER_URL: env.MIDNIGHT_INDEXER_URL,
    MIDNIGHT_INDEXER_WS_URL: env.MIDNIGHT_INDEXER_WS_URL,
  };
}

function toChallengeStatus(row: CredentialChallengeRow) {
  return {
    challengeId: row.id,
    status: row.status,
    deadline: Math.floor(row.deadline.getTime() / 1000),
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
  };
}

export const credentialRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential',
    {
      schema: {
        params: credentialParamsSchema,
        response: { 200: credentialDescriptorDtoSchema },
      },
    },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const found = await withServiceScope(app.db, async (scope) => {
        const entitlement = await findBuyerEntitlement(
          scope,
          store.id,
          request.params.orderId,
          request.params.entitlementId,
        );
        if (!entitlement) return null;
        const credential = await privacyCredentialsRepository.getByEntitlementId(
          scope,
          store.id,
          entitlement.id,
        );
        return { entitlement, credential };
      });
      if (!found) throw credentialNotFound();
      return {
        entitlementId: found.entitlement.id,
        scopeHex: bytesToHex(storeScope(store.id)),
        networkId: app.env.MIDNIGHT_NETWORK_ID,
        contractAddress: app.env.MIDNIGHT_CONTRACT_ADDRESS ?? null,
        claimed: found.credential !== null,
        credentialStatus: found.credential?.status ?? null,
        // Already public on-chain calldata (issue()'s argument); exposing it to the order-capability
        // holder lets the island's restore-from-wallet path verify a re-derived opening up front.
        commitment: found.credential?.commitment ?? null,
      };
    },
  );

  app.post(
    '/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim-challenges',
    {
      schema: {
        params: credentialParamsSchema,
        response: { 201: claimChallengeDtoSchema },
      },
      config: { rateLimit: CREDENTIAL_WRITE_RATE_LIMIT },
    },
    async (request, reply) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const row = await withServiceScope(app.db, async (scope) => {
        const entitlement = await findBuyerEntitlement(
          scope,
          store.id,
          request.params.orderId,
          request.params.entitlementId,
        );
        if (!entitlement) return null;
        // No worker job prunes this table: minting is the one moment the entitlement's spent and
        // expired nonces get deleted, which bounds growth to the nonces live within one TTL window.
        const now = new Date();
        await credentialClaimChallengesRepository.deleteStale(scope, store.id, entitlement.id, now);
        // Issued for ANY active entitlement, claimed or not: an idempotent repeat claim signs over
        // a fresh nonce too, so the claim route never needs an unauthenticated bypass.
        return credentialClaimChallengesRepository.create(scope, store.id, entitlement.id, {
          challenge: bytesToHex(new Uint8Array(randomBytes(32))),
          deadline: new Date(now.getTime() + CLAIM_CHALLENGE_TTL_MS),
        });
      });
      if (!row) throw credentialNotFound();
      reply.code(201);
      return { challenge: row.challenge, expiresAt: row.deadline.toISOString() };
    },
  );

  app.post(
    '/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-claim',
    {
      schema: {
        params: credentialParamsSchema,
        body: claimBodySchema,
        response: { 200: privacyCredentialDtoSchema },
      },
      config: { rateLimit: CREDENTIAL_WRITE_RATE_LIMIT },
    },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const commitment = request.body.commitment.replace(/^0x/i, '').toLowerCase();
      const holderPublicKey = request.body.holderPublicKey.toLowerCase();
      const signature = request.body.signature.toLowerCase();
      const challenge = request.body.challenge.toLowerCase();
      const outcome = await withServiceScope(app.db, async (scope) => {
        const entitlement = await findBuyerEntitlement(
          scope,
          store.id,
          request.params.orderId,
          request.params.entitlementId,
        );
        if (!entitlement) return { kind: 'not-found' } as const;
        const signed = verifyClaimSignature({
          holderPublicKeyHex: holderPublicKey,
          entitlementId: entitlement.id,
          commitmentHex: commitment,
          challengeHex: challenge,
          signatureHex: signature,
        });
        if (!signed) return { kind: 'invalid-signature' } as const;
        // Spend the nonce in the same transaction as the claim: a conflict below throws after
        // commit... no - `withServiceScope` commits only when this callback returns, and a
        // conflict is returned (not thrown), so a conflicting claim DOES burn its own nonce.
        // That is fine: the caller fetched it for themselves and can fetch another.
        const spent = await credentialClaimChallengesRepository.consume(
          scope,
          store.id,
          entitlement.id,
          challenge,
          new Date(),
        );
        if (!spent) return { kind: 'bad-challenge' } as const;
        const claim = await privacyCredentialsRepository.claimForEntitlement(
          scope,
          store.id,
          entitlement.id,
          { commitment, holderPublicKey },
        );
        if (claim.conflict) return { kind: 'conflict' } as const;
        return { kind: 'claimed', row: claim.row } as const;
      });
      switch (outcome.kind) {
        case 'not-found':
          throw credentialNotFound();
        case 'invalid-signature':
          throw new AppError('BAD_REQUEST', 'invalid holder signature');
        case 'bad-challenge':
          // Unknown, foreign, expired and already-spent all answer the same thing on purpose.
          throw new AppError('BAD_REQUEST', 'invalid or expired claim challenge');
        case 'conflict':
          throw new AppError(
            'CONFLICT',
            'this entitlement already has a credential for a different commitment or holder key',
          );
        case 'claimed':
          return toPrivacyCredentialDto(outcome.row);
      }
    },
  );

  app.post(
    '/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-challenges',
    {
      schema: {
        params: credentialParamsSchema,
        response: { 201: credentialChallengeDtoSchema },
      },
      config: { rateLimit: CREDENTIAL_WRITE_RATE_LIMIT },
    },
    async (request, reply) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const contractAddress = app.env.MIDNIGHT_CONTRACT_ADDRESS;
      const created = await withServiceScope(app.db, async (scope) => {
        const entitlement = await findBuyerEntitlement(
          scope,
          store.id,
          request.params.orderId,
          request.params.entitlementId,
        );
        if (!entitlement) return null;
        const credential = await privacyCredentialsRepository.getByEntitlementId(
          scope,
          store.id,
          entitlement.id,
        );
        if (!credential || credential.status !== 'active') return null;
        if (!contractAddress) throw unavailable('credentials not deployed');
        const challenge = new Uint8Array(randomBytes(32));
        const scopeBytes = storeScope(store.id);
        const entitlementBytes = entitlementIdBytes(entitlement.id);
        const row = await credentialChallengesRepository.create(scope, store.id, entitlement.id, {
          credentialId: credential.id,
          challenge: bytesToHex(challenge),
          proofRecord: bytesToHex(proofRecordFor(challenge, scopeBytes, entitlementBytes)),
          epoch: CHALLENGE_EPOCH,
          deadline: new Date(Date.now() + CHALLENGE_TTL_MS),
        });
        return { row, scopeBytes, entitlementBytes };
      });
      if (!created) throw credentialNotFound();
      if (!contractAddress) throw unavailable('credentials not deployed');
      reply.code(201);
      return {
        challengeId: created.row.id,
        challenge: created.row.challenge,
        epoch: String(created.row.epoch),
        deadline: Math.floor(created.row.deadline.getTime() / 1000),
        deadlineAt: created.row.deadline.toISOString(),
        scopeHex: bytesToHex(created.scopeBytes),
        entitlementIdHex: bytesToHex(created.entitlementBytes),
        proofRecordHex: created.row.proofRecord,
        contractAddress,
        networkId: app.env.MIDNIGHT_NETWORK_ID,
      };
    },
  );

  app.get(
    '/public/stores/:slug/orders/:orderId/entitlements/:entitlementId/credential-challenges/:challengeId',
    {
      schema: {
        params: challengeParamsSchema,
        response: { 200: credentialChallengeStatusDtoSchema },
      },
    },
    async (request) => {
      const store = await resolvePublishedStore(app.db, request.params.slug);
      const row = await withServiceScope(app.db, async (scope) => {
        const entitlement = await findBuyerEntitlement(
          scope,
          store.id,
          request.params.orderId,
          request.params.entitlementId,
        );
        if (!entitlement) return null;
        return credentialChallengesRepository.getById(
          scope,
          store.id,
          entitlement.id,
          request.params.challengeId,
        );
      });
      if (!row) throw credentialNotFound();
      if (row.status !== 'issued') return toChallengeStatus(row);
      return toChallengeStatus(await settleChallenge(app, store.id, row));
    },
  );
};

/**
 * Settles an `issued` challenge from the chain. The indexer is read BEFORE any deadline check: a
 * proof the contract accepted before the deadline stays valid even if this read happens after it.
 * An indexer failure leaves the row untouched.
 */
async function settleChallenge(
  app: FastifyInstance,
  storeId: string,
  row: CredentialChallengeRow,
): Promise<CredentialChallengeRow> {
  const contractAddress = app.env.MIDNIGHT_CONTRACT_ADDRESS;
  if (!contractAddress) throw unavailable('credentials not deployed');
  let fulfilled: boolean;
  try {
    fulfilled = await isProofFulfilled({
      endpoints: endpointsFromEnv(midnightEnv(app.env)),
      contractAddress,
      proofRecord: hexToBytes(row.proofRecord),
    });
  } catch {
    throw unavailable('could not read the Midnight indexer');
  }
  const now = new Date();
  const target = fulfilled
    ? 'verified'
    : now.getTime() >= row.deadline.getTime()
      ? 'expired'
      : null;
  if (target === null) return row;
  const updated = await withServiceScope(app.db, (scope) =>
    target === 'verified'
      ? credentialChallengesRepository.markVerified(scope, storeId, row.id, now)
      : credentialChallengesRepository.markExpired(scope, storeId, row.id, now),
  );
  if (updated) return updated;
  const current = await withServiceScope(app.db, (scope) =>
    credentialChallengesRepository.getById(scope, storeId, row.entitlementId, row.id),
  );
  return current ?? row;
}

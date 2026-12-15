// Mechanical "label simulations" rule (plan §13) for the non-durable storage drivers, in the style of
// `SIMULATED_HUSHH_LABEL` (packages/payments-hushh/src/server/simulation.ts).
//
// The `memory` and `fs` drivers are DEVELOPMENT AFFORDANCES (M2 design §2.2, ADR-0012 decision 3 and 5):
// their bytes live in process memory or on a function's ephemeral disk and do not survive a restart.
// Every port built over them carries this marker so `createStorage` can refuse them outside
// APP_ENV=local/test and so a UI or a readiness probe can say out loud that uploads are not durable.
//
// Kept free of imports so the production path never pulls a development driver into the bundle.

export const NON_DURABLE_STORAGE_LABEL =
  'DEVELOPMENT STORAGE - non-durable: bytes are kept in process memory or on an ephemeral disk and are lost on restart';

/** Structural marker carried by the `memory` and `fs` ports. */
export interface NonDurableStorageMarker {
  readonly durable: false;
  readonly nonDurableLabel: string;
}

/** True when `value` declares itself a non-durable (development) storage port. */
export function isNonDurableStorage(value: unknown): value is NonDurableStorageMarker {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { durable?: unknown; nonDurableLabel?: unknown };
  return v.durable === false && typeof v.nonDurableLabel === 'string';
}

import type * as __compactRuntime from '@midnight-ntwrk/compact-runtime';

export type Witnesses<PS> = {
  issuerSecretKey(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  holderSecret(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  entitlementSalt(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  entitlementPath(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, { leaf: Uint8Array,
                                                                                path: { sibling: { field: bigint
                                                                                                 },
                                                                                        goes_left: boolean
                                                                                      }[]
                                                                              }];
}

export type ImpureCircuits<PS> = {
  rotateIssuer(context: __compactRuntime.CircuitContext<PS>,
               newIssuerPk_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  issue(context: __compactRuntime.CircuitContext<PS>, commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  revoke(context: __compactRuntime.CircuitContext<PS>, commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  proveEntitlement(context: __compactRuntime.CircuitContext<PS>,
                   scope_0: Uint8Array,
                   entitlementId_0: Uint8Array,
                   challenge_0: Uint8Array,
                   epoch_0: bigint,
                   deadline_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type ProvableCircuits<PS> = {
  rotateIssuer(context: __compactRuntime.CircuitContext<PS>,
               newIssuerPk_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  issue(context: __compactRuntime.CircuitContext<PS>, commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  revoke(context: __compactRuntime.CircuitContext<PS>, commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  proveEntitlement(context: __compactRuntime.CircuitContext<PS>,
                   scope_0: Uint8Array,
                   entitlementId_0: Uint8Array,
                   challenge_0: Uint8Array,
                   epoch_0: bigint,
                   deadline_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type PureCircuits = {
  deriveIssuerPk(sk_0: Uint8Array): Uint8Array;
  entitlementCommitment(holder_0: Uint8Array,
                        scope_0: Uint8Array,
                        entitlementId_0: Uint8Array,
                        salt_0: Uint8Array): Uint8Array;
  revocationHandle(commitment_0: Uint8Array): Uint8Array;
  challengeNullifier(challenge_0: Uint8Array,
                     holder_0: Uint8Array,
                     epoch_0: bigint): Uint8Array;
  proofRecord(challenge_0: Uint8Array,
              scope_0: Uint8Array,
              entitlementId_0: Uint8Array): Uint8Array;
}

export type Circuits<PS> = {
  deriveIssuerPk(context: __compactRuntime.CircuitContext<PS>, sk_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  entitlementCommitment(context: __compactRuntime.CircuitContext<PS>,
                        holder_0: Uint8Array,
                        scope_0: Uint8Array,
                        entitlementId_0: Uint8Array,
                        salt_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  revocationHandle(context: __compactRuntime.CircuitContext<PS>,
                   commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  challengeNullifier(context: __compactRuntime.CircuitContext<PS>,
                     challenge_0: Uint8Array,
                     holder_0: Uint8Array,
                     epoch_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  proofRecord(context: __compactRuntime.CircuitContext<PS>,
              challenge_0: Uint8Array,
              scope_0: Uint8Array,
              entitlementId_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  rotateIssuer(context: __compactRuntime.CircuitContext<PS>,
               newIssuerPk_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  issue(context: __compactRuntime.CircuitContext<PS>, commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  revoke(context: __compactRuntime.CircuitContext<PS>, commitment_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  proveEntitlement(context: __compactRuntime.CircuitContext<PS>,
                   scope_0: Uint8Array,
                   entitlementId_0: Uint8Array,
                   challenge_0: Uint8Array,
                   epoch_0: bigint,
                   deadline_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type Ledger = {
  readonly issuer: Uint8Array;
  entitlements: {
    isFull(): boolean;
    checkRoot(rt_0: { field: bigint }): boolean;
    root(): __compactRuntime.MerkleTreeDigest;
    firstFree(): bigint;
    pathForLeaf(index_0: bigint, leaf_0: Uint8Array): __compactRuntime.MerkleTreePath<Uint8Array>;
    findPathForLeaf(leaf_0: Uint8Array): __compactRuntime.MerkleTreePath<Uint8Array> | undefined;
    history(): Iterator<__compactRuntime.MerkleTreeDigest>
  };
  revokedHandles: {
    isEmpty(): boolean;
    size(): bigint;
    member(elem_0: Uint8Array): boolean;
    [Symbol.iterator](): Iterator<Uint8Array>
  };
  nullifiers: {
    isEmpty(): boolean;
    size(): bigint;
    member(elem_0: Uint8Array): boolean;
    [Symbol.iterator](): Iterator<Uint8Array>
  };
  fulfilled: {
    isEmpty(): boolean;
    size(): bigint;
    member(elem_0: Uint8Array): boolean;
    [Symbol.iterator](): Iterator<Uint8Array>
  };
}

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>,
               issuerPk_0: Uint8Array): Promise<__compactRuntime.ConstructorResult<PS>>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
export declare const expectedVk: Record<string, string>;
export declare const circuitSignatures: __compactRuntime.CircuitSignatures;
export declare const declaredInterfaces: __compactRuntime.DeclaredInterfaces;

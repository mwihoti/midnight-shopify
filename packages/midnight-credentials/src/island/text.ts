export const CREDENTIAL_TESTNET_LABEL = 'TESTNET · no monetary value';

export const CREDENTIAL_PRIVACY_STATEMENT =
  'Your holder secret and salt stay in this browser and are never sent to the platform. If you claim with a wallet, they are derived from a wallet signature that also never leaves this browser. Claiming publishes only a commitment to the credential on the Midnight test network. Each ownership proof is a public transaction that shows an active holder of this entitlement proved it, not which holder or which entry.';

export const CREDENTIAL_TEXT = {
  title: 'Midnight credential',
  notEnabled: 'Credentials are not enabled for this store yet.',
  loading: 'Loading your credential status…',
  unclaimed:
    'Claim a privacy credential for this purchase. It is optional: your order and delivery do not depend on it.',
  claimed: 'Your credential is claimed.',
  issuing: 'Your credential is being issued on the test network. Check back in a few minutes.',
  issueFailed:
    'Issuing your credential failed. Contact the merchant so the issuance can be retried.',
  revoked: 'This credential has been revoked and can no longer be proven.',
  deviceWarning:
    'This browser keeps the secret that opens your credential. If you clear this browser’s storage or switch devices, the credential cannot be proven and must be reissued.',
  missingLocalSecret:
    'This browser does not hold the secret for the credential that was claimed, so it cannot prove ownership from here.',
  localSecretMismatch:
    'The secret this browser holds does not open the claimed credential — it was probably claimed from another browser or device.',
  restoreUnverifiable:
    'The service did not report the claimed credential’s commitment, so a restored secret could not be checked against it. Update the service and try again.',
  claimButton: 'Claim credential',
  walletClaimIntro:
    'A Midnight wallet was detected. Claiming with it derives the credential secret from a wallet signature, so the credential can be restored with the same wallet if this browser’s storage is lost.',
  claimWithoutWallet: 'Claim without a wallet',
  walletDeriving:
    'Waiting for the wallet to sign the derivation message. It is asked to sign twice: the second signature checks that the wallet signs deterministically.',
  walletNondeterministic:
    'This wallet randomizes its signatures, so a credential secret derived from it could never be restored. Claim without a wallet instead.',
  walletSignUnsupported:
    'This wallet’s connector does not support data signing, so it cannot derive a credential secret. Claim without a wallet instead.',
  restoreIntro:
    'If this credential was claimed with a wallet, the same wallet can restore the secret by signing the derivation message again.',
  restoring: 'Waiting for the wallet to re-sign the derivation message…',
  walletMismatch:
    'This wallet’s signature does not reproduce the claimed credential. If the credential was claimed with a wallet, use that wallet on the same network; if it was claimed without one, it cannot be restored.',
  claiming: 'Claiming…',
  proveButton: 'Prove ownership',
  chooseWallet: 'Choose a Midnight wallet to sign the ownership proof.',
  noWallet:
    'No Midnight wallet detected. Install a DApp Connector wallet such as Lace, then reload.',
  proofServerLabel: 'Prove with a local proof server instead of the wallet',
  proving:
    'Requesting a challenge and proving ownership on the test network. This can take a minute.',
  verifying: 'Proof submitted. Waiting for the platform to confirm it on-chain.',
  verified: 'Ownership verified on the test network.',
  expired: 'The proof window closed before the proof was confirmed. Try again.',
  refresh: 'Refresh status',
  claimConflict:
    'This entitlement was already claimed with a different device or commitment. The existing credential stays as it is.',
  notFound: 'This order or entitlement could not be found.',
  badRequest: 'The claim was rejected as malformed. Reload the page and try again.',
  invalidSignature:
    'The device signature for this claim was rejected. Reload the page and try again.',
  staleChallenge:
    'The one-time claim code was already used or has expired. Click “Claim credential” again to fetch a fresh one.',
  unavailable: 'The credential service is temporarily unavailable. Try again shortly.',
  mainnetRefused: 'This island refuses mainnet networks.',
  networkMismatch: 'The connected wallet is on a different network than this credential.',
} as const;

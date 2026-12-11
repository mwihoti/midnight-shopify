// Every string the "Pay with Hushh" island shows. Kept in one place so the honest labels (plan section 13)
// are easy to audit and so tests can assert on the exact text.
import { HUSHH_TESTNET_LABEL } from '../common/pay-instructions.js';
import { NIGHT_DECIMALS } from '../common/encoding.js';

export { HUSHH_TESTNET_LABEL };

/**
 * Honest privacy statement, repeated on every Hushh payment surface. Adapted from the upstream Hushh
 * README with one qualification: upstream's "no server learns who got paid" does not hold here, because
 * the store server chooses the commitment for a known merchant (ADR-0009), so it knows which merchant
 * each invoice pays. What stays true is that the deposit itself carries no merchant identity.
 */
export const HUSHH_PRIVACY_STATEMENT = {
  heading: 'What is private and what is not',
  isPrivate: [
    'The merchant identity is not in the tip: the deposit carries no name, handle or key, only a commitment.',
    'This store knows which merchant each invoice pays (it chose the commitment), but it never holds the merchant key: only the merchant can claim.',
  ],
  isPublic: [
    'Tips are unshielded NIGHT: your wallet address, the amount and the receiving wallet are public.',
    'A claim reveals which deposit it spent. Names, payment keys and linked handles are public.',
  ],
  footnote:
    'Hushh is an unaudited prototype on a Midnight test network. NIGHT here is a test token with no monetary value.',
} as const;

export const ISLAND_TEXT = {
  title: 'Pay with Hushh',
  subtitle: 'NIGHT on Midnight testnet',
  noWallet: 'No Midnight wallet detected — install Lace or 1AM, then rescan.',
  rescan: 'Rescan wallets',
  connect: (walletName: string) => `Connect ${walletName}`,
  connecting: 'Waiting for the wallet to approve the connection…',
  connected: (walletName: string, networkId: string) =>
    `Connected to ${walletName} on ${networkId}`,
  pay: (amount: string, merchant: string) => `Pay ${amount} NIGHT to ${merchant}`,
  payTo: (merchant: string) => `Paying ${merchant}`,
  expires: (iso: string) => `Invoice expires ${iso}`,
  expired: 'This invoice has expired; request a new one.',
  verifying: 'Checking the invoice commitment…',
  verified: 'Instructions verified: the commitment matches the merchant key.',
  invalid: (reason: string) => `Invalid pay instructions: ${reason}`,
  proverHeading: 'Proving',
  proverWallet: 'Prove with the wallet (recommended)',
  proverLocal: 'Prove with a local proof server (Lace: http://localhost:6300)',
  proverUrlLabel: 'Proof server URL',
  paid: 'Payment submitted. The merchant will see it once the deposit is indexed.',
  txId: 'Transaction id',
  retry: 'Try again',
  stepPrefix: 'Step',
} as const;

export const PAY_STEP_LABELS = {
  sealing: 'Sealing the note to the merchant key',
  proving: 'Generating the zero-knowledge proof',
  wallet: 'Balancing and signing in your wallet',
  submitting: 'Submitting to Midnight',
} as const;

export type PayStep = keyof typeof PAY_STEP_LABELS;
export const PAY_STEPS: readonly PayStep[] = ['sealing', 'proving', 'wallet', 'submitting'];

/** Base units -> "5.000000" (exact, no floats). */
export function formatNight(amountBaseUnits: bigint): string {
  const scale = 10n ** BigInt(NIGHT_DECIMALS);
  const whole = amountBaseUnits / scale;
  const frac = (amountBaseUnits % scale).toString().padStart(NIGHT_DECIMALS, '0');
  return `${whole}.${frac}`;
}

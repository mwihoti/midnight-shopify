// Recipient resolution against the registry ledger:
//   "ada@example.com"         -> linked email
//   "@alice" / "alice"        -> linked X handle, then the .night name
//   "alice.night"             -> the .night name only

import type * as Registry from './contracts/registry.js';
import { lookupEmail, lookupName, lookupSocial, type NameRecord } from './client.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function looksLikeEmail(s: string): boolean {
  return EMAIL_RE.test(s.trim());
}

/** Resolve a name, X handle or email to its passport record, or null when nobody owns it. */
export function resolveRecipient(ledger: Registry.Ledger, input: string): NameRecord | null {
  const raw = input.trim();
  if (!raw) return null;
  try {
    if (looksLikeEmail(raw)) return lookupEmail(ledger, raw);
    const clean = raw.toLowerCase().replace(/^@/, '');
    if (!clean.endsWith('.night')) {
      const bySocial = lookupSocial(ledger, `x:${clean}`);
      if (bySocial) return bySocial;
    }
    return lookupName(ledger, clean);
  } catch {
    // Not encodable as a name / handle / email: nobody can own it.
    return null;
  }
}

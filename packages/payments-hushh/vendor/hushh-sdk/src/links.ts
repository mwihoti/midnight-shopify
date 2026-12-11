// Claim-link encoding. A claim link carries only the 32-byte link secret,
// base64url-encoded without padding; the tip and box keys derive from it
// (see linkKeys). Whoever holds the encoded string can claim the tip.

export function encodeLinkSecret(secret: Uint8Array): string {
  if (secret.length !== 32) throw new Error('link secret must be 32 bytes');
  return btoa(String.fromCharCode(...secret)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeLinkSecret(encoded: string): Uint8Array {
  const b64 = encoded.trim().replace(/-/g, '+').replace(/_/g, '/');
  let bin: string;
  try {
    bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  } catch {
    throw new Error('Invalid claim link.');
  }
  const out = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (out.length !== 32) throw new Error('Invalid claim link.');
  return out;
}

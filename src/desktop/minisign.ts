/**
 * Minisign signature verification (the format Tauri's updater signs with), on Node's crypto.
 *
 * A Tauri `.sig` / feed `signature` value is the base64 of a minisign signature file:
 *
 *   untrusted comment: ...
 *   <base64: 'Ed' | 'ED', key id (8), Ed25519 signature (64)>
 *   trusted comment: ...
 *   <base64: Ed25519 signature (64) over (signature || trusted comment)>
 *
 * 'Ed' signs the data directly; 'ED' signs the BLAKE2b-512 digest of the data. The public key
 * is the base64 of a two-line minisign public key file whose second line is base64 of
 * 'Ed' + key id (8) + Ed25519 public key (32).
 */

import { createHash, createPublicKey, verify } from 'node:crypto';

// DER prefix of an Ed25519 SubjectPublicKeyInfo; the 32 key bytes follow.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface MinisignPublicKey {
  keyId: Buffer;
  key: Buffer;
}

function lines(text: string): string[] {
  return text
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/** Parse the base64-wrapped public key file that tauri.conf.json carries. */
export function parsePublicKey(wrappedBase64: string): MinisignPublicKey {
  const text = Buffer.from(wrappedBase64.trim(), 'base64').toString('utf8');
  const body = lines(text)[1];
  const raw = body ? Buffer.from(body, 'base64') : Buffer.alloc(0);
  if (raw.length !== 42 || raw.toString('latin1', 0, 2) !== 'Ed') {
    throw new Error('malformed minisign public key');
  }
  return { keyId: raw.subarray(2, 10), key: raw.subarray(10, 42) };
}

function verifyEd25519(key: Buffer, message: Buffer, signature: Buffer): boolean {
  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, key]),
    format: 'der',
    type: 'spki',
  });
  return verify(null, message, publicKey, signature);
}

/**
 * The trusted comment of `signatureBase64` when it is a valid minisign signature of `data` made by `publicKey` (both
 * signatures: the data and the trusted comment); null otherwise, malformed input included. The file must be exactly the
 * four lines minisign writes (an untrusted comment, the signature, the trusted comment, the global signature), with at
 * most one newline after the last: anything else could carry a second comment that is not the one signed.
 */
export function verifiedTrustedComment(
  data: Buffer,
  signatureBase64: string,
  publicKey: MinisignPublicKey
): string | null {
  try {
    const text = Buffer.from(signatureBase64.trim(), 'base64').toString('utf8');
    const ls = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
    if (ls.length !== 4) return null;
    const [untrustedLine, sigLine, commentLine, globalLine] = ls as [
      string,
      string,
      string,
      string,
    ];
    if (!untrustedLine.startsWith('untrusted comment:')) return null;
    if (!commentLine.startsWith('trusted comment:')) return null;
    const sigBytes = Buffer.from(sigLine, 'base64');
    if (sigBytes.length !== 74 || sigBytes.toString('base64') !== sigLine) return null;
    const algo = sigBytes.toString('latin1', 0, 2);
    if (algo !== 'Ed' && algo !== 'ED') return null;
    if (!sigBytes.subarray(2, 10).equals(publicKey.keyId)) return null;
    const signature = sigBytes.subarray(10, 74);
    const message = algo === 'ED' ? createHash('blake2b512').update(data).digest() : data;
    if (!verifyEd25519(publicKey.key, message, signature)) return null;
    const comment = commentLine.slice('trusted comment:'.length).replace(/^ /, '');
    const globalSig = Buffer.from(globalLine, 'base64');
    if (globalSig.length !== 64 || globalSig.toString('base64') !== globalLine) return null;
    const signed = Buffer.concat([signature, Buffer.from(comment, 'utf8')]);
    return verifyEd25519(publicKey.key, signed, globalSig) ? comment : null;
  } catch {
    return null;
  }
}

/** True only when `signatureBase64` is a valid minisign signature of `data` made by `publicKey`. */
export function verifyMinisign(
  data: Buffer,
  signatureBase64: string,
  publicKey: MinisignPublicKey
): boolean {
  return verifiedTrustedComment(data, signatureBase64, publicKey) !== null;
}

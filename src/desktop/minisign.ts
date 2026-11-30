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
 * True only when `signatureBase64` is a valid minisign signature of `data` made by `publicKey`
 * (both signatures: the data and the trusted comment). Malformed input is a plain false.
 */
export function verifyMinisign(
  data: Buffer,
  signatureBase64: string,
  publicKey: MinisignPublicKey
): boolean {
  try {
    const text = Buffer.from(signatureBase64.trim(), 'base64').toString('utf8');
    const ls = lines(text);
    const sigLine = ls[1];
    const commentLine = ls[2];
    const globalLine = ls[3];
    if (!sigLine || !commentLine || !globalLine) return false;
    if (!commentLine.startsWith('trusted comment:')) return false;
    const sigBytes = Buffer.from(sigLine, 'base64');
    if (sigBytes.length !== 74) return false;
    const algo = sigBytes.toString('latin1', 0, 2);
    if (algo !== 'Ed' && algo !== 'ED') return false;
    if (!sigBytes.subarray(2, 10).equals(publicKey.keyId)) return false;
    const signature = sigBytes.subarray(10, 74);
    const message = algo === 'ED' ? createHash('blake2b512').update(data).digest() : data;
    if (!verifyEd25519(publicKey.key, message, signature)) return false;
    const trusted = Buffer.from(commentLine.slice('trusted comment:'.length).replace(/^ /, ''));
    const globalSig = Buffer.from(globalLine, 'base64');
    if (globalSig.length !== 64) return false;
    return verifyEd25519(publicKey.key, Buffer.concat([signature, trusted]), globalSig);
  } catch {
    return false;
  }
}

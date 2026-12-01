import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { MinisignPublicKey } from '@editmamei/desktop/minisign.ts';

/** A throwaway Ed25519 key that can sign in the minisign layout Tauri produces. */
export function makeMinisignKey(): {
  publicKey: MinisignPublicKey;
  wrappedPublicKey: string;
  signFile: (data: Buffer, mode?: 'Ed' | 'ED', trusted?: string) => string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const keyId = Buffer.from('0102030405060708', 'hex');
  const pub = Buffer.concat([Buffer.from('Ed'), keyId, raw]);
  const wrappedPublicKey = Buffer.from(
    `untrusted comment: minisign public key: TEST\n${pub.toString('base64')}\n`
  ).toString('base64');
  const signFile = (data: Buffer, mode: 'Ed' | 'ED' = 'ED', trusted = 'timestamp:1'): string => {
    const message = mode === 'ED' ? createHash('blake2b512').update(data).digest() : data;
    const sig = sign(null, message, privateKey);
    const body = Buffer.concat([Buffer.from(mode), keyId, sig]).toString('base64');
    const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey).toString(
      'base64'
    );
    const text = `untrusted comment: signature from test key\n${body}\ntrusted comment: ${trusted}\n${global}\n`;
    return Buffer.from(text).toString('base64');
  };
  return { publicKey: { keyId, key: raw }, wrappedPublicKey, signFile };
}

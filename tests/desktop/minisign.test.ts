import { describe, it, expect } from 'vitest';
import { parsePublicKey, verifyMinisign } from '@editmamei/desktop/minisign.ts';
import { DESKTOP_UPDATER_PUBKEY } from '@editmamei/desktop/installer.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeMinisignKey } from '../helpers/minisign-fixture.js';

describe('verifyMinisign', () => {
  const data = Buffer.from('installer bytes');

  it('accepts a prehashed (ED) signature', () => {
    const k = makeMinisignKey();
    expect(verifyMinisign(data, k.signFile(data, 'ED'), parsePublicKey(k.wrappedPublicKey))).toBe(
      true
    );
  });

  it('accepts a legacy (Ed) signature', () => {
    const k = makeMinisignKey();
    expect(verifyMinisign(data, k.signFile(data, 'Ed'), k.publicKey)).toBe(true);
  });

  it('rejects tampered data', () => {
    const k = makeMinisignKey();
    const sig = k.signFile(data);
    expect(verifyMinisign(Buffer.from('installer bytez'), sig, k.publicKey)).toBe(false);
  });

  it('rejects a signature from another key', () => {
    const a = makeMinisignKey();
    const b = makeMinisignKey();
    expect(verifyMinisign(data, a.signFile(data), b.publicKey)).toBe(false);
  });

  it('rejects a tampered trusted comment', () => {
    const k = makeMinisignKey();
    const text = Buffer.from(k.signFile(data), 'base64').toString('utf8');
    const forged = Buffer.from(text.replace('timestamp:1', 'timestamp:2')).toString('base64');
    expect(verifyMinisign(data, forged, k.publicKey)).toBe(false);
  });

  it('rejects malformed input without throwing', () => {
    const k = makeMinisignKey();
    expect(verifyMinisign(data, 'not base64 at all', k.publicKey)).toBe(false);
    expect(verifyMinisign(data, '', k.publicKey)).toBe(false);
    expect(() => parsePublicKey('AAAA')).toThrow();
  });
});

describe('pinned key', () => {
  it('matches the key in desktop/src-tauri/tauri.conf.json', () => {
    const conf = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8')
    ) as { plugins: { updater: { pubkey: string } } };
    expect(DESKTOP_UPDATER_PUBKEY).toBe(conf.plugins.updater.pubkey);
    expect(parsePublicKey(DESKTOP_UPDATER_PUBKEY).key).toHaveLength(32);
  });
});

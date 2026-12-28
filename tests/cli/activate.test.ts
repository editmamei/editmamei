import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runActivate } from '@editmamei/cli/activate.ts';
import { readLicense } from '@editmamei/license/store.ts';
import type { PolarConfig } from '@editmamei/license/config.ts';
import type { FetchLike } from '@editmamei/license/polar-client.ts';

const cfg: PolarConfig = { env: 'sandbox', baseUrl: 'https://api.test/v1', organizationId: 'org' };

const okFetch: FetchLike = async (url) => {
  const body = url.includes('/activate')
    ? {
        id: 'act',
        license_key: { id: 'lk', display_key: '****-Z', status: 'granted', expires_at: null },
      }
    : {
        id: 'lk',
        status: 'granted',
        limit_activations: 2,
        usage: 1,
        validations: 1,
        expires_at: null,
        last_validated_at: null,
        display_key: '****-Z',
      };
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};

describe('runActivate', () => {
  let dir: string;
  let out: string;
  let err: string;
  const o = (s: string) => {
    out += s;
  };
  const e = (s: string) => {
    err += s;
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-cli-'));
    out = '';
    err = '';
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('activates and prints the unlock confirmation', async () => {
    await runActivate({
      key: 'EDIT-99999999-9999-4999-8999-999999999999',
      stdout: o,
      stderr: e,
      dir,
      fetchImpl: okFetch,
      config: cfg,
    });
    expect(out).toContain('Pro is unlocked');
    expect(out).toContain('****-Z');
    expect(readLicense({ dir })?.status).toBe('granted');
  });

  it('errors (exit 1) with a usage message when the key is missing', async () => {
    await expect(runActivate({ stdout: o, stderr: e, dir, env: {} })).rejects.toThrow();
    expect(err).toContain('Usage: editmamei activate');
  });

  it('takes the key from EDITMAMEI_LICENSE_KEY when no argument is given', async () => {
    await runActivate({
      env: { EDITMAMEI_LICENSE_KEY: ' EDIT-99999999-9999-4999-8999-999999999999 ' },
      stdout: o,
      stderr: e,
      dir,
      fetchImpl: okFetch,
      config: cfg,
    });
    expect(out).toContain('Pro is unlocked');
  });

  it('prefers the key argument over the environment', async () => {
    await expect(
      runActivate({
        key: 'EDIT-99999999-9999-4999-8999-999999999999',
        env: { EDITMAMEI_LICENSE_KEY: 'ignored' },
        stdout: o,
        stderr: e,
        dir,
        fetchImpl: async (url, init) => {
          expect(String(init?.body ?? '')).not.toContain('ignored');
          return okFetch(url, init);
        },
        config: cfg,
      })
    ).resolves.toBeUndefined();
  });

  it('surfaces a seat-limit error to the user', async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 403,
      text: async () => '{"detail":"License key activation limit already reached"}',
    });
    await expect(
      runActivate({
        key: 'EDIT-77777777-7777-4777-8777-777777777777',
        stdout: o,
        stderr: e,
        dir,
        fetchImpl,
        config: cfg,
      })
    ).rejects.toThrow('seat_limit_reached');
    expect(err).toContain('maximum of 2 devices');
  });

  it('names an inactive key in its code, which Desktop reads, and stores nothing', async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 403,
      text: async () => '{"detail":"License key is no longer active."}',
    });
    await expect(
      runActivate({
        key: 'EDIT-77777777-7777-4777-8777-777777777777',
        stdout: o,
        stderr: e,
        dir,
        fetchImpl,
        config: cfg,
      })
    ).rejects.toThrow(/^license_inactive$/);
    expect(err).toContain('Activation failed: This license key is no longer active.');
    expect(readLicense({ dir })).toBeNull();
  });

  it('refuses a mistyped key without contacting the license server', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async (...a) => {
      calls++;
      return okFetch(...a);
    };
    await expect(
      runActivate({ key: 'EDIT-1234', stdout: o, stderr: e, dir, fetchImpl, config: cfg })
    ).rejects.toThrow('invalid_license');
    expect(calls).toBe(0);
    expect(err).toContain("isn't an Editmamei license key");
    expect(readLicense({ dir })).toBeNull();
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runLicenseStatus } from '@editmamei/cli/license.ts';
import { writeLicense, type LicenseRecord } from '@editmamei/license/store.ts';
import type { PolarConfig } from '@editmamei/license/config.ts';
import type { FetchLike } from '@editmamei/license/polar-client.ts';

const cfg: PolarConfig = { env: 'sandbox', baseUrl: 'https://api.test/v1', organizationId: 'org' };

function rec(over: Partial<LicenseRecord> = {}): LicenseRecord {
  return {
    key: 'EDIT-ABCDEF01-2345-4678-89AB-CDEF01234567',
    organization_id: 'org',
    status: 'granted',
    expires_at: null,
    activation_id: 'a',
    device_hash: 'd',
    display_key: '****-Z',
    last_validated_at: new Date().toISOString(),
    ...over,
  };
}

const grantedFetch: FetchLike = async () => ({
  ok: true,
  status: 200,
  text: async () =>
    JSON.stringify({
      id: 'lk',
      status: 'granted',
      limit_activations: 2,
      usage: 0,
      validations: 2,
      expires_at: null,
      last_validated_at: null,
      display_key: '****-Z',
    }),
});

describe('runLicenseStatus', () => {
  let dir: string;
  let out: string;
  const o = (s: string) => {
    out += s;
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-cli-'));
    out = '';
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prompts to activate when there is no license', async () => {
    await runLicenseStatus({ stdout: o, dir });
    expect(out).toContain('No license activated');
  });

  it('shows Pro unlocked after an online re-check returns granted', async () => {
    writeLicense(rec(), { dir });
    let calls = 0;
    const counting: FetchLike = async (...a) => {
      calls++;
      return grantedFetch(...a);
    };
    await runLicenseStatus({ stdout: o, dir, fetchImpl: counting, config: cfg });
    expect(calls).toBe(1);
    expect(out).toMatch(/Pro:\s+unlocked/);
    expect(out).not.toContain('offline');
  });

  it('degrades to the cached verdict + offline note when the re-check fails', async () => {
    // Old check → grace-expired once we can't refresh.
    writeLicense(rec({ last_validated_at: new Date(0).toISOString() }), { dir });
    const fetchImpl: FetchLike = async () => {
      throw new Error('offline');
    };
    await runLicenseStatus({ stdout: o, dir, fetchImpl, config: cfg });
    expect(out).toContain('offline');
    expect(out).toMatch(/Pro:\s+locked \(grace-expired\)/);
  });

  /** The report of `license --json` when every request gets this answer. */
  async function report(status: number, detail: string): Promise<Record<string, unknown>> {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status,
      text: async () => JSON.stringify({ detail }),
    });
    out = '';
    await runLicenseStatus({
      stdout: o,
      dir,
      fetchImpl,
      config: cfg,
      json: true,
      client: { sleep: async () => {} },
    });
    return JSON.parse(out) as Record<string, unknown>;
  }

  it.each([
    [404, 'License key is no longer active.', true, false],
    [404, 'Not found', false, false],
    [403, 'Forbidden', false, false],
    [403, 'License key has expired.', false, false],
    [422, 'Unprocessable', false, false],
    [429, 'slow down', false, true],
    [503, 'busy', false, true],
  ])(
    'tells a key that is not accepted, a refused check and a check that got no answer apart (HTTP %i: %s)',
    async (status, detail, refused, offline) => {
      writeLicense(rec(), { dir });
      const stored = readFileSync(join(dir, 'license.json'), 'utf8');
      expect(await report(status, detail)).toMatchObject({
        refused,
        offline,
        // The verdict stays the cached one either way.
        entitled: true,
        reason: 'granted',
      });
      expect(readFileSync(join(dir, 'license.json'), 'utf8')).toBe(stored);
    }
  );

  it('says that the key has expired when the stored record has no end date, and not that it is offline', async () => {
    writeLicense(rec({ last_validated_at: new Date(0).toISOString() }), { dir });
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 403,
      text: async () => '{"detail":"License key has expired."}',
    });
    await runLicenseStatus({ stdout: o, dir, fetchImpl, config: cfg });
    expect(out).toContain('This license key has expired.');
    expect(out).toContain('last saved check');
    expect(out).not.toContain('offline');
  });

  it('reads as offline when nothing answers', async () => {
    writeLicense(rec(), { dir });
    const fetchImpl: FetchLike = async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    };
    const client = { sleep: async () => {} };
    await runLicenseStatus({ stdout: o, dir, fetchImpl, config: cfg, json: true, client });
    expect(JSON.parse(out)).toMatchObject({ offline: true, refused: false });
  });

  it('says that the key is not accepted, and not that the network is the reason', async () => {
    writeLicense(rec({ last_validated_at: new Date(0).toISOString() }), { dir });
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 404,
      text: async () => '{"detail":"License key is no longer active."}',
    });
    await runLicenseStatus({ stdout: o, dir, fetchImpl, config: cfg });
    expect(out).toContain('no longer accepts this key');
    expect(out).not.toContain('offline');
  });
});

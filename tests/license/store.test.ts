import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  readLicense,
  writeLicense,
  clearLicense,
  licensePath,
  nextHighWaterMark,
  readCheckState,
  stampModuleCheck,
  updateCheckState,
  checkStatePath,
  type LicenseRecord,
} from '@editmamei/license/store.ts';

const rec: LicenseRecord = {
  key: 'ETTA-K',
  organization_id: 'org',
  status: 'granted',
  expires_at: null,
  activation_id: 'act_1',
  device_hash: 'dh',
  display_key: '****-Z',
  last_validated_at: '2026-01-01T00:00:00.000Z',
};

describe('license store', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-store-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a record (null before write)', () => {
    expect(readLicense({ dir })).toBeNull();
    writeLicense(rec, { dir });
    expect(readLicense({ dir })).toEqual(rec);
  });

  it('clearLicense removes the file and is idempotent', () => {
    writeLicense(rec, { dir });
    expect(existsSync(licensePath({ dir }))).toBe(true);
    clearLicense({ dir });
    clearLicense({ dir });
    expect(existsSync(licensePath({ dir }))).toBe(false);
  });

  it('returns null (no throw) on malformed JSON', () => {
    writeFileSync(licensePath({ dir }), '{ not valid json');
    expect(readLicense({ dir })).toBeNull();
  });

  it('returns null when required fields are missing', () => {
    writeFileSync(licensePath({ dir }), JSON.stringify({ key: 'K' }));
    expect(readLicense({ dir })).toBeNull();
  });

  it('round-trips high_water_mark when present', () => {
    const withHwm: LicenseRecord = { ...rec, high_water_mark: '2026-01-02T00:00:00.000Z' };
    writeLicense(withHwm, { dir });
    expect(readLicense({ dir })).toEqual(withHwm);
  });

  it('accepts a legacy record (no high_water_mark key at all) as valid', () => {
    // Simulates a license.json written before this field existed.
    writeFileSync(licensePath({ dir }), JSON.stringify(rec));
    const read = readLicense({ dir });
    expect(read).toEqual(rec);
    expect(read?.high_water_mark).toBeUndefined();
  });
});

describe('nextHighWaterMark', () => {
  const NOW = Date.parse('2026-07-07T00:00:00.000Z');
  const DAY_MS = 24 * 60 * 60 * 1000;

  it('no existing record → the candidate timestamp becomes the high-water-mark', () => {
    expect(nextHighWaterMark(null, NOW)).toBe(new Date(NOW).toISOString());
  });

  it('existing high_water_mark behind the candidate → advances forward', () => {
    const existing: LicenseRecord = {
      ...rec,
      high_water_mark: new Date(NOW - DAY_MS).toISOString(),
    };
    expect(nextHighWaterMark(existing, NOW)).toBe(new Date(NOW).toISOString());
  });

  it('existing high_water_mark AHEAD of the candidate (clock rolled back) → stays pinned, never regresses', () => {
    const existing: LicenseRecord = { ...rec, high_water_mark: new Date(NOW).toISOString() };
    const rolledBack = NOW - 2 * DAY_MS;
    expect(nextHighWaterMark(existing, rolledBack)).toBe(new Date(NOW).toISOString());
  });

  it('legacy existing record (no high_water_mark field) does NOT fall back to its last_validated_at', () => {
    // last_validated_at is far in the FUTURE relative to the candidate — if this
    // were used as a floor, a legitimately-corrected clock would get pinned to a
    // bogus future value forever. It must be ignored; only the candidate counts.
    const legacy: LicenseRecord = {
      ...rec,
      last_validated_at: new Date(NOW + 30 * DAY_MS).toISOString(),
    };
    expect(nextHighWaterMark(legacy, NOW)).toBe(new Date(NOW).toISOString());
  });
});

/**
 * The check-state sidecar. Everything here is scheduling, never entitlement — so
 * the tests that matter most are the degradation ones: a missing, unreadable or
 * hand-mangled file must read as "no marker" (check now), which is the behaviour
 * that existed before the file did. A sidecar that could fail closed would be a
 * way to lock out a paying user, which is exactly what it must never be.
 */
describe('license check-state sidecar', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-check-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads as empty before anything is written', () => {
    expect(readCheckState({ dir })).toEqual({});
  });

  it('merges fields across separate updates rather than replacing the file', () => {
    updateCheckState({ validate_retry_after: 1000 }, { dir });
    updateCheckState({ module_retry_after: 2000 }, { dir });
    expect(readCheckState({ dir })).toEqual({
      validate_retry_after: 1000,
      module_retry_after: 2000,
    });
  });

  it('a null value removes just that marker and leaves the others', () => {
    updateCheckState({ validate_retry_after: 1000, module_retry_after: 2000 }, { dir });
    updateCheckState({ validate_retry_after: null }, { dir });
    expect(readCheckState({ dir })).toEqual({ module_retry_after: 2000 });
  });

  it('lives in its own file — writing markers never touches the license record', () => {
    writeLicense(rec, { dir });
    updateCheckState({ validate_retry_after: 1000 }, { dir });
    expect(readLicense({ dir })).toEqual(rec);
    expect(checkStatePath({ dir })).not.toBe(licensePath({ dir }));
  });

  it('unparseable JSON degrades to no markers instead of throwing', () => {
    writeFileSync(checkStatePath({ dir }), '{ not json');
    expect(() => readCheckState({ dir })).not.toThrow();
    expect(readCheckState({ dir })).toEqual({});
  });

  it('drops non-numeric markers field by field', () => {
    writeFileSync(
      checkStatePath({ dir }),
      JSON.stringify({ validate_retry_after: 'soon', module_retry_after: 2000 })
    );
    expect(readCheckState({ dir })).toEqual({ module_retry_after: 2000 });
  });

  it('keeps a wait per host build, newest four, and drops malformed entries', () => {
    stampModuleCheck('a', 1000, { dir });
    stampModuleCheck('b', 2000, { dir });
    expect(readCheckState({ dir }).module_checks).toEqual({ a: 1000, b: 2000 });
    for (const [h, at] of [
      ['c', 3000],
      ['d', 4000],
      ['e', 500],
    ] as const)
      stampModuleCheck(h, at, { dir });
    // The host just stamped is always kept; the one whose wait ends soonest goes.
    expect(Object.keys(readCheckState({ dir }).module_checks ?? {}).sort()).toEqual([
      'b',
      'c',
      'd',
      'e',
    ]);
    writeFileSync(
      checkStatePath({ dir }),
      JSON.stringify({ module_checks: { ok: 5, bad: 'soon', ['x'.repeat(121)]: 7 } })
    );
    expect(readCheckState({ dir })).toEqual({ module_checks: { ok: 5 } });
    writeFileSync(checkStatePath({ dir }), JSON.stringify({ module_checks: [1, 2] }));
    expect(readCheckState({ dir })).toEqual({});
  });

  it('clearLicense drops the sidecar too, so a marker never outlives its record', () => {
    writeLicense(rec, { dir });
    updateCheckState({ validate_retry_after: 1000 }, { dir });
    clearLicense({ dir });
    expect(existsSync(checkStatePath({ dir }))).toBe(false);
    expect(readCheckState({ dir })).toEqual({});
  });

  it('an unwritable home is swallowed — a marker that cannot be saved is not an error', () => {
    const gone = join(dir, 'missing', '\0bad');
    expect(() => updateCheckState({ validate_retry_after: 1 }, { dir: gone })).not.toThrow();
  });
});

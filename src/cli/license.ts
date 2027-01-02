/**
 * `editmamei license` — re-check the license online (best-effort) and show it
 * plus whether Pro is currently unlocked (and why not, if locked). Falls back
 * to the cached verdict when offline / unconfigured.
 */

import { readLicense } from '../license/store.js';
import { evaluateEntitlement, refresh, type LicenseOps } from '../license/entitlement.js';
import { PolarLicenseError } from '../license/polar-client.js';

export interface LicenseStatusOptions extends LicenseOps {
  stdout?: (s: string) => void;
  /** Print the cached verdict as JSON (never the key). */
  json?: boolean;
}

export async function runLicenseStatus(opts: LicenseStatusOptions = {}): Promise<void> {
  const out = opts.stdout ?? ((s) => process.stdout.write(s));
  let rec = readLicense(opts);
  if (!rec) {
    if (opts.json) {
      out(
        JSON.stringify({ activated: false, entitled: false, reason: 'no-license' }, null, 2) + '\n'
      );
      return;
    }
    out('No license activated on this device.\n');
    out('  Activate Pro with: editmamei activate <license-key>\n');
    return;
  }

  // Best-effort online re-check — refreshes the cached verdict so a
  // revocation / lapse propagates. Degrade to the cached record on failure.
  let offline = false;
  // The server answered, and does not accept the key: being online will not help.
  let refused = false;
  // The server answered with something else than a verdict: what it came to, in words.
  let failed: string | null = null;
  try {
    const updated = await refresh(opts);
    if (updated) rec = updated;
  } catch (e) {
    if (!(e instanceof PolarLicenseError)) throw e;
    refused = e.code === 'license_inactive';
    offline = e.code === 'network' || e.code === 'transient';
    if (!refused && !offline) failed = e.message;
  }

  const ent = evaluateEntitlement(rec, opts.now ? opts.now() : Date.now());
  if (opts.json) {
    const report = {
      activated: true,
      display_key: rec.display_key,
      status: rec.status,
      expires_at: rec.expires_at,
      last_validated_at: rec.last_validated_at,
      entitled: ent.entitled,
      reason: ent.reason,
      offline,
      refused,
    };
    out(JSON.stringify(report, null, 2) + '\n');
    return;
  }
  out('Editmamei license\n');
  out(`  License:    ${rec.display_key}\n`);
  out(`  Status:     ${rec.status}\n`);
  out(`  Expires:    ${rec.expires_at ?? 'never (perpetual)'}\n`);
  out(`  Last check: ${rec.last_validated_at}\n`);
  out(`  Pro:        ${ent.entitled ? 'unlocked' : `locked (${ent.reason})`}\n`);
  if (offline) out('  (offline — showing last cached check)\n');
  if (failed) out(`  ${failed} Showing the last saved check.\n`);
  if (refused) {
    out(
      '  The license server no longer accepts this key. If your plan changed, activate the key ' +
        'from your newest purchase email.\n'
    );
  }
}

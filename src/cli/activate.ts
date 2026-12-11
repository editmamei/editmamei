/**
 * `editmamei activate [<license-key>]` — register this device and
 * unlock Pro. Tokenless: no Polar secret ships in the client.
 */

import { activate, type LicenseOps } from '../license/entitlement.js';
import { PolarLicenseError } from '../license/polar-client.js';
import { provisionModules, type ProvisionOptions } from '../delivery/provision.js';
import { renderDepsStep, type RenderDepsRunner } from './render-deps-step.js';

export interface ActivateOptions extends LicenseOps {
  key?: string;
  /** Where `EDITMAMEI_LICENSE_KEY` is read when there is no key argument (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
  /** Override the delivery config/fetch (tests / localhost wrangler dev). */
  delivery?: Pick<ProvisionOptions, 'config' | 'fetchImpl'>;
  /** The render helper's system check (tests). */
  renderDeps?: RenderDepsRunner;
}

export async function runActivate(opts: ActivateOptions = {}): Promise<void> {
  const out = opts.stdout ?? ((s) => process.stdout.write(s));
  const err = opts.stderr ?? ((s) => process.stderr.write(s));
  // The key may come from the environment so a calling app can keep it off the command line.
  const env = opts.env ?? process.env;
  const key = (opts.key || env.EDITMAMEI_LICENSE_KEY || '').trim();
  // Not kept for anything this process starts later.
  delete env.EDITMAMEI_LICENSE_KEY;
  if (!key) {
    err('Usage: editmamei activate <license-key>  (or set EDITMAMEI_LICENSE_KEY)\n');
    throw new Error('missing license key');
  }
  try {
    const rec = await activate(key, opts);
    out(`Activated — Pro is unlocked on this device.\n`);
    out(`  License: ${rec.display_key}\n`);
    out(`  Status:  ${rec.status}\n`);
    out(`  Expires: ${rec.expires_at ?? 'never (perpetual)'}\n`);

    // Fetch + install entitled Pro modules (Phase B). A clean no-op when the
    // delivery endpoint isn't configured (Phase A); never fails activation.
    const prov = await provisionModules(key, {
      dir: opts.dir,
      now: opts.now,
      config: opts.delivery?.config,
      fetchImpl: opts.delivery?.fetchImpl,
    });
    for (const m of prov.installed) out(`  Installed ${m.sku} module v${m.version}.\n`);
    for (const s of prov.skipped) out(`  ${s.sku} module already up to date (v${s.version}).\n`);
    for (const e of prov.errors) {
      err(`  Warning: could not provision the ${e.sku} module: ${e.message}\n`);
    }
    await renderDepsStep(out, err, opts.renderDeps);

    out(`\nRestart your MCP client (Claude Desktop / Claude Code) to load Pro tools.\n`);
  } catch (e) {
    if (e instanceof PolarLicenseError) {
      err(`Activation failed: ${e.message}\n`);
      throw new Error(e.code, { cause: e });
    }
    throw e;
  }
}

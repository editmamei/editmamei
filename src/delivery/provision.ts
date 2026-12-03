/**
 * provisionModules — the activate-time fetch loop. After a license is activated
 * (or refreshed), pull every entitled module from the delivery service, verify
 * its integrity + decryptability, and install it locally so the boot path can
 * load it. Idempotent: a SKU already at the manifest's latest version is skipped.
 *
 * Non-fatal by contract: a license activates whether or not modules provision.
 * When the delivery endpoint isn't configured (Phase A / pre-deploy) this is a
 * clean no-op (`notConfigured`); transient/network/server failures are collected
 * as `errors` (Pro tools simply stay dark until a later retry) rather than
 * throwing — the user keeps a valid, activated license either way.
 */

import { DeliveryClient, DeliveryError, type DeliveryFetch } from './client.js';
import type { DeliveryConfig } from './config.js';
import { CONTENT_KEY_ALG, sha256Hex } from './crypto.js';
import {
  verifyModuleSignature,
  verifyModuleSignatureV2,
  digestsRootSha256Hex,
  isModuleFileDigestArray,
  type ModuleFileDigest,
} from './signing.js';
import { installModule, readInstalledModule, readInstalledVersion, VERSION_RE } from './store.js';
import { KERNEL_ABI } from '../kernel/host-api.js';
import { readLicense, type LicenseStoreOptions } from '../license/store.js';
import { Logger } from '../utils/logger.js';

const logger = new Logger('Modules');

/**
 * The manifest's `sku` and `version` become filesystem path components (the
 * install dir) and ultimately an `import()` target — so they are NEVER trusted
 * as paths. We constrain both to a plain sku / strict semver before any path or
 * fetch use. The Worker constrains its own routes the same way; the
 * client must not assume the manifest it consumed is honest. The Ed25519
 * signature below also covers (sku, version), but these checks fail-close even
 * an unsigned or malformed manifest before it can touch the filesystem.
 *
 * `VERSION_RE` is exported: `module-lifecycle.ts` validates an installed
 * module's version against the same shape before trusting it in a semver
 * comparison (the forward-compat degrade), rather than assuming
 * `compareVersions`'s "already validated" precondition holds for every caller.
 */
const SKU_RE = /^[a-z0-9-]{2,32}$/;
export { VERSION_RE };

/**
 * Hard cap on a downloaded module artifact — defense-in-depth against a hostile
 * server streaming an OOM-sized body before integrity can be checked. The real
 * Pro bundle (handlers + 3 go-core binaries) is a few MB; 64 MB is generous.
 */
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

/**
 * Stable code for the refusals a CALLER has to branch on; messages are not API.
 * `abi_too_new` is the one an entitled user hits routinely — a fielded host after
 * an ABI bump — and it is NOT a delivery failure: nothing is wrong except the
 * host's age, so the self-heal reports it as "update Editmamei" rather than as a
 * provisioning error (see `ModuleLifecycle.reprovisionIfModuleSkipped`).
 * `abi_invalid` means the manifest entry itself is malformed. Absent on every
 * other error, which callers treat uniformly.
 */
export type ProvisionErrorCode = 'abi_invalid' | 'abi_too_new';

export interface ProvisionResult {
  installed: { sku: string; version: string }[];
  skipped: { sku: string; version: string; reason: string }[];
  errors: { sku: string; message: string; code?: ProvisionErrorCode }[];
  /** True when no delivery endpoint is configured (Phase A) — a clean no-op. */
  notConfigured: boolean;
}

export interface ProvisionOptions extends LicenseStoreOptions {
  /** Injected delivery fetch (tests). */
  fetchImpl?: DeliveryFetch;
  /** Override the resolved delivery config (tests / localhost wrangler dev). */
  config?: DeliveryConfig;
  /** Injected clock (tests). */
  now?: () => number;
  /** Injected retry backoff delay for the delivery client (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Override the pinned Ed25519 signing public keys (tests supply an ephemeral
   * key). Omitted → the production keys pinned in signing.ts.
   */
  signingKeys?: readonly string[];
  /**
   * Re-install even when the installed pointer is already at the manifest's
   * `latest` version. Bypasses ONLY the up-to-date version-equality skip — the cure
   * for a corrupt/unverifiable on-disk install (self-heal `'corrupt'`, and every
   * `editmamei repair`). It NEVER weakens verification (SKU/semver shape, sha256,
   * signature, GCM decrypt all still run) and does NOT override the downgrade guard
   * below: a lower `latest` is still refused. Omitted/false → normal idempotence.
   */
  force?: boolean;
}

export async function provisionModules(
  key: string,
  opts: ProvisionOptions = {}
): Promise<ProvisionResult> {
  const result: ProvisionResult = {
    installed: [],
    skipped: [],
    errors: [],
    notConfigured: false,
  };

  // The stored activation for this key, so the server can check the key is used from a
  // machine it was activated on. Absent (not yet written, or another key): sent without it.
  const license = readLicense(opts);
  const activationId = license?.key === key ? license.activation_id : undefined;

  let client: DeliveryClient;
  try {
    client = new DeliveryClient({
      config: opts.config,
      fetchImpl: opts.fetchImpl,
      sleep: opts.sleep,
      activationId,
    });
  } catch (e) {
    if (e instanceof DeliveryError && e.code === 'not_configured') {
      result.notConfigured = true;
      return result;
    }
    // A misconfigured endpoint — e.g. a plaintext EDITMAMEI_DELIVERY_URL rejected
    // by assertSecureEndpoint — is non-fatal by contract: record it and
    // keep the activated license rather than throwing out of provisioning.
    result.errors.push({ sku: '*', message: errMsg(e) });
    return result;
  }

  let manifest;
  try {
    manifest = await client.fetchManifest(key);
  } catch (e) {
    result.errors.push({ sku: '*', message: errMsg(e) });
    return result;
  }

  for (const [sku, entry] of Object.entries(manifest.modules)) {
    try {
      // The server-supplied sku/version become path components + an import()
      // target — validate their shape before any path or fetch use.
      if (!SKU_RE.test(sku)) {
        result.errors.push({ sku, message: `manifest sku '${sku}' has an invalid format` });
        continue;
      }
      const latest = entry.latest;
      if (typeof latest !== 'string' || !VERSION_RE.test(latest)) {
        result.errors.push({
          sku,
          message: `manifest version '${latest}' for ${sku} is not valid semver`,
        });
        continue;
      }
      // `abi` is the host↔module contract version, and it is unvalidated manifest
      // JSON (`fetchManifest` casts the parse; the `number` type is compile-time
      // only). It flows into the installed pointer and, past it, into
      // `installModule` → `pruneOldModuleVersions`, which DELETES the version that
      // currently works — so it is checked HERE, before any artifact fetch or
      // install. Two distinct refusals, because the cures differ:
      //   - MALFORMED — missing, or any non-integer / <1 value. A value that is not
      //     a JSON number at all (absent, a string, a bool, null, or a non-finite,
      //     which `JSON.stringify` writes as `null`) persists a pointer that
      //     `readInstalledModule` then rejects on EVERY boot, wedging the host into
      //     a permanent forced re-provision. An out-of-range *number* like 0 or 0.5
      //     is milder — it persists fine and merely leaves Pro dark via the
      //     load-time gate — but it is still nothing this host can run. The cure is
      //     a corrected manifest, so the message points at the entry.
      //   - TOO NEW (> KERNEL_ABI) — well-formed and probably correct: this host is
      //     simply older than the published module, the ordinary state of a fielded
      //     install after an ABI bump. The cure is "update Editmamei", and the
      //     working install must be left exactly as it is.
      // 1 is the lowest ABI ever published; the load-time `HOST_MIN_ABI` gate
      // remains the authority on the low side of the acceptance window.
      const abi = entry.abi;
      if (!Number.isInteger(abi) || abi < 1) {
        result.errors.push({
          sku,
          code: 'abi_invalid',
          message: `the manifest entry for ${sku} declares an invalid abi '${String(abi)}' (expected a whole number of at least 1) — refusing to install it`,
        });
        continue;
      }
      if (abi > KERNEL_ABI) {
        result.errors.push({
          sku,
          code: 'abi_too_new',
          message: `the published ${sku} module needs a newer Editmamei than this one (module abi ${abi}, this host runs up to abi ${KERNEL_ABI}) — update Editmamei; the installed module is left as it is`,
        });
        continue;
      }
      const installed = readInstalledModule(sku, opts);
      // Up-to-date idempotence — skipped UNLESS `force` (a corrupt-install repair
      // re-downloads the same version). `force` bypasses ONLY this equality check.
      if (installed && installed.version === latest && !opts.force) {
        result.skipped.push({ sku, version: latest, reason: 'up-to-date' });
        continue;
      }
      // Downgrade guard: the Ed25519 signature binds
      // (sku, version, sha256), so an OLD signature can't be replayed onto a NEW
      // version — but a compromised/rolled-back manifest could still pin an older,
      // genuinely signed (and possibly vulnerable) release, and `pruneOldModuleVersions`
      // would then DELETE the newer install. Refuse to move BACKWARDS; only forward
      // upgrades install. `force` deliberately does NOT reach this check (it only
      // bypassed the equality skip above, where versions are EQUAL so this is a
      // no-op) — a legitimate publisher rollback ships as a HIGHER version, never a
      // client flag. Blocked path `continue`s before install AND before any prune.
      // The floor falls back to the version a damaged pointer still names: a pointer
      // that fails the strict shape check (the 'corrupt' self-heal case) must not
      // lift the guard for the forced re-provision that follows.
      const floor = installed?.version ?? readInstalledVersion(sku, opts);
      if (floor && compareVersions(latest, floor) < 0) {
        result.skipped.push({
          sku,
          version: latest,
          reason: `downgrade-blocked (installed v${floor} is newer than manifest latest v${latest})`,
        });
        continue;
      }
      const vEntry = entry.versions[latest];
      if (!vEntry) {
        result.errors.push({ sku, message: `manifest has no descriptor for ${sku} v${latest}` });
        continue;
      }
      if (typeof vEntry.size === 'number' && vEntry.size > MAX_ARTIFACT_BYTES) {
        result.errors.push({
          sku,
          message: `artifact for ${sku} v${latest} exceeds the ${MAX_ARTIFACT_BYTES}-byte cap (declared ${vEntry.size})`,
        });
        continue;
      }

      const blob = await client.fetchArtifact(key, sku, latest);
      if (blob.length > MAX_ARTIFACT_BYTES) {
        result.errors.push({
          sku,
          message: `artifact for ${sku} v${latest} exceeds the ${MAX_ARTIFACT_BYTES}-byte cap`,
        });
        continue;
      }
      const digest = sha256Hex(blob);
      if (digest !== vEntry.sha256) {
        result.errors.push({
          sku,
          message: `sha256 mismatch for ${sku} v${latest} (expected ${vEntry.sha256}, got ${digest})`,
        });
        continue;
      }

      // Authenticity gate: the artifact must carry a valid OFFLINE
      // signature over (sku, version, sha256) from a pinned key. sha256 + the GCM
      // tag only prove the bytes match what THIS server said and decrypt with
      // THIS server's key — not that WE authored them. Without this, a compromised
      // delivery Worker / R2 / TLS could ship arbitrary code the host imports +
      // spawns. Refuse to install anything we can't verify.
      const sig = vEntry.sig;
      if (!verifyModuleSignature(sku, latest, digest, sig, opts.signingKeys)) {
        result.errors.push({
          sku,
          message: `signature verification failed for ${sku} v${latest} — refusing to install unverified module code`,
        });
        continue;
      }

      // v2 fast-boot fields (optional — an older manifest omits both `files` and
      // `sig_v2`, which is exactly the unchanged v1-only path). When present,
      // verify `sig_v2` NOW, against the manifest's OWN claimed digest list —
      // before this install ever persists it. A pointer must never carry v2
      // material we ourselves couldn't verify: `loadVerifiedModule` re-checks
      // `sig_v2` again at boot, but it trusts installed.json to only ever
      // contain what provisioning already vetted. Failure here does NOT fail
      // the install — v1 (sha256 + `sig`, checked above) is the load-bearing
      // trust; v2 is a pure boot-time speed optimization on top of it, so
      // refusing to persist a bad v2 pair just means boot keeps doing the full
      // regen every time (visibly slow, never a silent downgrade of trust).
      let filesForRec: ModuleFileDigest[] | undefined;
      let sigV2ForRec: string | undefined;
      if (vEntry.files !== undefined || vEntry.sig_v2 !== undefined) {
        if (
          isModuleFileDigestArray(vEntry.files) &&
          typeof vEntry.sig_v2 === 'string' &&
          verifyModuleSignatureV2(
            sku,
            latest,
            digest,
            digestsRootSha256Hex(vEntry.files),
            vEntry.sig_v2,
            opts.signingKeys
          )
        ) {
          filesForRec = vEntry.files;
          sigV2ForRec = vEntry.sig_v2;
        } else {
          logger.warn(
            `${sku} v${latest} manifest carried v2 fast-boot fields that failed verification — ` +
              `installing via v1 trust only (boot will keep doing the full regen for this module)`
          );
        }
      }

      const contentKey: unknown = await client.fetchKey(key, sku);
      // The key response is unvalidated JSON and goes into the pointer verbatim. A
      // value `readInstalledModule` would reject leaves a pointer it can't read, so
      // check its shape here, before anything is written.
      if (
        typeof contentKey !== 'object' ||
        contentKey === null ||
        (contentKey as { alg?: unknown }).alg !== CONTENT_KEY_ALG ||
        typeof (contentKey as { key?: unknown }).key !== 'string'
      ) {
        result.errors.push({
          sku,
          message: `the content key for ${sku} v${latest} is not an ${CONTENT_KEY_ALG} key — refusing to install it`,
        });
        continue;
      }
      const { alg, key: contentKeyB64 } = contentKey as { alg: string; key: string };
      // installModule decrypts + unpacks the bundle (GCM-authenticated, so a
      // key/artifact mismatch throws here and is caught below rather than leaving
      // Pro half-installed). The verified signature is persisted with the pointer
      // so the BOOT path can re-verify it (see store.loadVerifiedModule).
      // `sig` is non-null here: verifyModuleSignature returns false for undefined.
      installModule(
        {
          sku,
          version: latest,
          abi,
          sha256: digest,
          alg,
          content_key: contentKeyB64,
          sig: sig as string,
          ...(filesForRec && sigV2ForRec ? { files: filesForRec, sig_v2: sigV2ForRec } : {}),
        },
        blob,
        opts
      );
      result.installed.push({ sku, version: latest });
    } catch (e) {
      result.errors.push({ sku, message: errMsg(e) });
    }
  }

  return result;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Compare two strict-semver strings (the VERSION_RE shape: `major.minor.patch`
 * with an optional `-prerelease`) by SemVer 2.0 precedence. Returns <0 when
 * a<b, 0 when equal, >0 when a>b. A release outranks a prerelease of the same
 * core. Prerelease identifiers are dot-separated: numeric ones compare
 * numerically, a numeric identifier sorts below an alphanumeric one, and when
 * all shared identifiers are equal the shorter set sorts lower. Both inputs are
 * already VERSION_RE-validated before this is called.
 *
 * Exported: `module-lifecycle.ts` reuses it for the forward-compat per-tool
 * degrade (installed module version vs. host `VERSION`) rather than
 * duplicating the comparison.
 */
export function compareVersions(a: string, b: string): number {
  const [aCore, aPre] = splitPrerelease(a);
  const [bCore, bPre] = splitPrerelease(b);
  const ap = aCore.split('.').map(Number);
  const bp = bCore.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (ap[i] !== bp[i]) return ap[i] - bp[i];
  }
  if (aPre === bPre) return 0;
  if (aPre === undefined) return 1; // release > prerelease of the same core
  if (bPre === undefined) return -1;
  const aIds = aPre.split('.');
  const bIds = bPre.split('.');
  for (let i = 0; i < Math.min(aIds.length, bIds.length); i++) {
    const x = aIds[i];
    const y = bIds[i];
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
      continue;
    }
    if (xNum) return -1; // numeric < alphanumeric
    if (yNum) return 1;
    return x < y ? -1 : 1;
  }
  return aIds.length - bIds.length;
}

/** Split on the FIRST '-' only: a prerelease may itself contain dashes. */
function splitPrerelease(v: string): [string, string | undefined] {
  const at = v.indexOf('-');
  return at < 0 ? [v, undefined] : [v.slice(0, at), v.slice(at + 1)];
}

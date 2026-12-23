/**
 * Raw developers: the programs that turn a raw camera file into a picture an editor opens, and the
 * rule that picks one. The first verb backend that is not an editor: Photoshop's Camera Raw (only
 * with Photoshop), the user's own darktable or RawTherapee, and the built-in LibRaw, used last.
 *
 * The rule:
 *   - the developer the call names, or a refusal saying why it can't run;
 *   - working in Photoshop: Camera Raw;
 *   - otherwise the photo decides: the developer whose own edits sit beside it (darktable's
 *     `<photo>.xmp`, RawTherapee's `.pp3`), then darktable, then RawTherapee, then LibRaw;
 *   - a developer that can't take a setting the call gives is passed over, and the result says so.
 * Every result names the developer, why it was chosen, and what else is installed, so the user can
 * ask for another.
 *
 * Trust boundary: nothing here runs a program. Discovery reads fixed install places and one
 * environment variable per program (external.ts); LibRaw is only ever the engine's own copy.
 */
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EditorId } from '../verbs/types.js';
import { isRemote } from '../core/remote-guard.js';
import {
  locateProgram,
  notInstalledSentence,
  realDiscover,
  sidecarCandidates,
  type DiscoverDeps,
  type ExternalDeveloper,
} from './external.js';
import { librawDir, resolveLibRaw, type LibRawTools, type Runner } from './libraw.js';
import { sandboxRunner, sandboxedLibRaw } from './sandbox.js';

export type RawDeveloperId = 'camera_raw' | 'darktable' | 'rawtherapee' | 'libraw';
export const RAW_DEVELOPERS: readonly RawDeveloperId[] = [
  'camera_raw',
  'darktable',
  'rawtherapee',
  'libraw',
];

export const DEVELOPER_LABEL: Record<RawDeveloperId, string> = {
  camera_raw: 'Photoshop Camera Raw',
  darktable: 'darktable',
  rawtherapee: 'RawTherapee',
  libraw: 'LibRaw (built in)',
};

/** The raw settings a call can give, by field name. */
export type RawSetting =
  'white_balance' | 'exposure' | 'highlight_recovery' | 'lens_profile' | 'use_sidecar';

/** Which settings each developer takes. bit_depth works everywhere. */
const TAKES: Record<RawDeveloperId, readonly RawSetting[]> = {
  camera_raw: ['white_balance', 'exposure', 'lens_profile'],
  darktable: ['use_sidecar'],
  rawtherapee: ['white_balance', 'exposure', 'highlight_recovery', 'lens_profile', 'use_sidecar'],
  libraw: ['white_balance', 'exposure', 'highlight_recovery'],
};

/** Developers whose settings files we look for beside the photo. */
export type Sidecars = Partial<Record<ExternalDeveloper, string>>;

export interface PickInput {
  /** The editor the result opens in. */
  editor: EditorId;
  /** What the call asked for; 'auto' or absent picks by the rule. */
  asked?: RawDeveloperId | 'auto';
  /** The settings the call gives (white_balance only when it is not a plain as_shot/auto). */
  settings: readonly RawSetting[];
  /** True when white_balance is a value only Camera Raw has (daylight, tungsten and the like). */
  cameraRawOnlyWhiteBalance?: boolean;
  /** The developers that can run here. */
  available: ReadonlySet<RawDeveloperId>;
  /** The settings files found beside the photo, by developer. */
  sidecars: Sidecars;
  /** use_sidecar false: the photo's own edits are not wanted, so they don't pick the developer. */
  sidecarsOff?: boolean;
}

export type PickReason = 'asked' | 'editor' | 'sidecar' | 'first_installed' | 'built_in';

export interface Pick {
  developer: RawDeveloperId;
  reason: PickReason;
  /** Developers passed over because they don't take a setting the call gives. */
  passedOver: { developer: RawDeveloperId; settings: RawSetting[] }[];
  /** The others that can run here. */
  others: RawDeveloperId[];
}

export class RawPickError extends Error {
  constructor(
    message: string,
    readonly fields: string[] = []
  ) {
    super(message);
  }
}

const missingFrom = (id: RawDeveloperId, input: PickInput): RawSetting[] => {
  const miss = input.settings.filter((s) => !TAKES[id].includes(s));
  if (id !== 'camera_raw' && input.cameraRawOnlyWhiteBalance && !miss.includes('white_balance'))
    miss.push('white_balance');
  return miss;
};

const why = (id: RawDeveloperId): string => {
  if (id === 'camera_raw') return 'Camera Raw runs only in Photoshop: use editor photoshop.';
  if (id === 'libraw') return 'The built-in developer (LibRaw) is not in this build.';
  return notInstalledSentence(id);
};

/** Pick the developer for one raw file. Throws RawPickError with the sentence to show. */
export function pickDeveloper(input: PickInput): Pick {
  const runsHere = (x: RawDeveloperId) =>
    input.available.has(x) && (x !== 'camera_raw' || input.editor === 'photoshop');
  const others = (d: RawDeveloperId) => RAW_DEVELOPERS.filter((x) => x !== d && runsHere(x));
  const asked = input.asked && input.asked !== 'auto' ? input.asked : undefined;
  if (asked) {
    if (asked === 'camera_raw' && input.editor !== 'photoshop')
      throw new RawPickError(why('camera_raw'), ['developer']);
    if (!input.available.has(asked)) throw new RawPickError(why(asked), ['developer']);
    const miss = missingFrom(asked, input);
    if (miss.length)
      throw new RawPickError(
        `${DEVELOPER_LABEL[asked]} doesn't take ${miss.join(', ')} here. ${takesSentence(asked)}`,
        miss
      );
    return { developer: asked, reason: 'asked', passedOver: [], others: others(asked) };
  }
  const order: { id: RawDeveloperId; reason: PickReason }[] = [];
  if (input.editor === 'photoshop') order.push({ id: 'camera_raw', reason: 'editor' });
  if (!input.sidecarsOff) {
    for (const id of ['darktable', 'rawtherapee'] as const)
      if (input.sidecars[id]) order.push({ id, reason: 'sidecar' });
  }
  for (const id of ['darktable', 'rawtherapee'] as const)
    order.push({ id, reason: 'first_installed' });
  order.push({ id: 'libraw', reason: 'built_in' });
  const passedOver: Pick['passedOver'] = [];
  const seen = new Set<RawDeveloperId>();
  for (const { id, reason } of order) {
    if (seen.has(id) || !input.available.has(id)) continue;
    if (id === 'camera_raw' && input.editor !== 'photoshop') continue;
    seen.add(id);
    const miss = missingFrom(id, input);
    if (miss.length) {
      passedOver.push({ developer: id, settings: miss });
      continue;
    }
    return { developer: id, reason, passedOver, others: others(id) };
  }
  const usable = RAW_DEVELOPERS.filter(runsHere);
  if (!usable.length)
    throw new RawPickError(
      'No raw developer can run here. Install darktable (darktable.org) or RawTherapee (rawtherapee.com), or open the raw in Photoshop.',
      []
    );
  const fields = [...new Set(passedOver.flatMap((p) => p.settings))];
  throw new RawPickError(
    `None of the raw developers here takes ${fields.join(', ')}: ${usable.map(takesSentence).join(' ')}`,
    fields
  );
}

/** One sentence on what a developer takes. */
export function takesSentence(id: RawDeveloperId): string {
  const t = TAKES[id];
  return `${DEVELOPER_LABEL[id]} takes ${t.length ? t.join(', ') : 'no settings'}${id === 'camera_raw' ? '' : ' and bit_depth'}.`;
}

const REASON_TEXT: Record<PickReason, string> = {
  asked: 'you asked for it',
  editor: 'the photo opens in Photoshop',
  sidecar: 'its own edits for this photo sit beside it',
  first_installed: 'it is installed, and the first choice when the photo has no edits of its own',
  built_in: 'no other raw developer is installed',
};

/** Why it ran. A developer reached after others were passed over is named for that. */
function reasonText(pick: Pick): string {
  if (pick.passedOver.length && pick.reason !== 'asked' && pick.reason !== 'editor')
    return 'it is the first developer here that takes the settings given';
  return REASON_TEXT[pick.reason];
}

/** What a raw result says about its developer: the line for the text, and the structured record. */
export function developerReport(
  pick: Pick,
  label: string,
  sidecarApplied: string | undefined
): { text: string; record: Record<string, unknown> } {
  const name = DEVELOPER_LABEL[pick.developer];
  const passed = pick.passedOver.map(
    (p) =>
      `${DEVELOPER_LABEL[p.developer]} was passed over: it doesn't take ${p.settings.join(', ')}.`
  );
  const text =
    `Raw developer: ${label}, chosen because ${reasonText(pick)}` +
    (sidecarApplied ? ` (applied ${sidecarApplied})` : '') +
    '. ' +
    passed.join(' ') +
    (passed.length ? ' ' : '') +
    (pick.others.length
      ? `Also available: ${pick.others.map((d) => DEVELOPER_LABEL[d]).join(', ')}; develop op=open_raw with developer=<${pick.others.join('|')}> uses one of them. `
      : '') +
    'Tell the user which raw developer was used.';
  return {
    text: text.trim(),
    record: {
      used: pick.developer,
      name,
      program: label,
      reason: pick.reason,
      ...(sidecarApplied ? { sidecar: sidecarApplied } : {}),
      ...(pick.passedOver.length ? { passed_over: pick.passedOver } : {}),
      others: pick.others,
    },
  };
}

// ── what is on this machine ─────────────────────────────────────────────────

/** The engine's own LibRaw folder: `<dist>/bin/libraw/<platform>`. */
export function engineLibRaw(): LibRawTools | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolveLibRaw(librawDir(join(here, '..', 'bin')));
}

/** LibRaw as WebAssembly, where the app that carries this engine put it. */
function engineSandbox(): LibRawTools | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  return sandboxedLibRaw(join(here, '..', 'bin', 'libraw', 'wasm'));
}

export interface Machine {
  discover: DiscoverDeps;
  libraw: LibRawTools | undefined;
  run?: Runner;
}

export const realMachine = (): Machine =>
  isRemote() ? remoteMachine() : { discover: realDiscover(), libraw: engineLibRaw() };

/**
 * For calls from another device: the sandboxed LibRaw or nothing. No installed program is looked
 * for, and no settings file beside the photo is read.
 */
export const remoteMachine = (libraw = engineSandbox()): Machine => ({
  discover: { platform: process.platform, env: {}, isFile: () => false, readDir: () => [] },
  libraw,
  run: sandboxRunner,
});

/** The developers installed here (Camera Raw is left to the caller, which knows Photoshop). */
export function installedDevelopers(m: Machine): { id: RawDeveloperId; path?: string }[] {
  const out: { id: RawDeveloperId; path?: string }[] = [];
  for (const id of ['darktable', 'rawtherapee'] as const) {
    const found = locateProgram(id, m.discover);
    if ('path' in found) out.push({ id, path: found.path });
  }
  if (m.libraw) out.push({ id: 'libraw' });
  return out;
}

/** The settings files beside the photo, by the developer that wrote them. */
export function sidecarsBeside(
  source: string,
  isFile: (p: string) => boolean = regularFile
): Sidecars {
  const out: Sidecars = {};
  for (const id of ['darktable', 'rawtherapee'] as const) {
    const found = sidecarCandidates(id, source).find(isFile);
    if (found) out[id] = found;
  }
  return out;
}

function regularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Developing a raw file into a new document, for any editor: develop op=open_raw with settings,
 * and open_photo on a raw file in an editor that can't read raw itself (GIMP), with none.
 *
 * The developer is picked by src/raw/developers.ts. Camera Raw runs through the Photoshop binding
 * (the caller's `cameraRaw`); the others develop into a 16- or 8-bit TIFF in a private temp folder,
 * which the editor opens before the folder is removed. Every result names the developer that ran
 * and what else is installed.
 */
import { realpath, rename } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { ToolResult } from '../core/tool-registry.js';
import { PathArgumentError, requireLocalPath } from '../utils/local-path.js';
import {
  DEVELOPER_LABEL,
  RawPickError,
  developerReport,
  installedDevelopers,
  pickDeveloper,
  realMachine,
  sidecarsBeside,
  type Machine,
  type RawDeveloperId,
  type RawSetting,
} from '../raw/developers.js';
import {
  RAW_EXTENSIONS,
  RawError,
  parseDevelop,
  rawErrorSentence,
  rawExtension,
  withDevelopedRaw,
} from '../raw/libraw.js';
import { sc } from './adapters/util.js';
import { labelOf } from './editors.js';
import { VerbError, type EditorId } from './types.js';

type Args = Record<string, unknown>;

let machine: () => Machine = realMachine;
/** Tests: what the developers see of this machine (programs, LibRaw, a fake runner). */
export function setRawMachine(m: (() => Machine) | undefined): void {
  machine = m ?? realMachine;
}

/** The developers a status call lists: Camera Raw when Photoshop is there, then what is installed. */
export function rawDevelopersHere(photoshop: boolean): RawDeveloperId[] {
  return [
    ...(photoshop ? (['camera_raw'] as const) : []),
    ...installedDevelopers(machine()).map((d) => d.id),
  ];
}

const CAMERA_RAW_ONLY_WB = (wb: unknown) => wb !== undefined && wb !== 'as_shot' && wb !== 'auto';

/** The settings the call gives that a developer has to take: defaults ask for nothing. */
export function givenSettings(a: Args): RawSetting[] {
  const out: RawSetting[] = [];
  if (a.white_balance !== undefined && a.white_balance !== 'as_shot') out.push('white_balance');
  if (a.exposure !== undefined && a.exposure !== 0) out.push('exposure');
  if (a.highlight_recovery !== undefined && a.highlight_recovery !== 'blend')
    out.push('highlight_recovery');
  if (a.lens_profile === true) out.push('lens_profile');
  if (a.use_sidecar === true) out.push('use_sidecar');
  return out;
}

export interface RawOpenHooks {
  /** Photoshop: develop and open with Camera Raw. Absent in other editors. */
  cameraRaw?: (a: Args) => Promise<ToolResult>;
  /** Open the developed TIFF in this editor; the result carries `document`. */
  openTiff: (tiff: string) => Promise<ToolResult>;
  /** The editor's name as this call's host shows it. Absent: its built-in name. */
  label?: string;
}

/** Develop the raw file at a.file_path and open it in `editor`. */
export async function developAndOpen(
  a: Args,
  editor: EditorId,
  hooks: RawOpenHooks
): Promise<ToolResult> {
  let path: string;
  try {
    path = requireLocalPath('file_path', a.file_path, {
      percentAsWritten: editor === 'photocraft',
    });
  } catch (e) {
    if (e instanceof PathArgumentError)
      throw new VerbError(e.message, 'bad_input', { fields: ['file_path'] });
    throw e;
  }
  if (rawExtension(path) === undefined)
    throw new VerbError(
      `"${path}" is not a camera raw file (${RAW_EXTENSIONS.join(', ')}). open_photo opens other images.`,
      'bad_input',
      { fields: ['file_path'] }
    );
  const m = machine();
  const installed = installedDevelopers(m).map((d) => d.id);
  const available = new Set<RawDeveloperId>([
    ...(hooks.cameraRaw ? (['camera_raw'] as const) : []),
    ...installed,
  ]);
  const sidecars = sidecarsBeside(path, m.discover.isFile);
  const asked = (a.developer ?? 'auto') as RawDeveloperId | 'auto';
  let pick;
  try {
    pick = pickDeveloper({
      editor,
      asked,
      settings: givenSettings(a),
      cameraRawOnlyWhiteBalance: CAMERA_RAW_ONLY_WB(a.white_balance),
      available,
      sidecars,
      sidecarsOff: a.use_sidecar === false,
    });
  } catch (e) {
    if (e instanceof RawPickError)
      throw new VerbError(e.message, 'unsupported_field', { editor, fields: e.fields });
    throw e;
  }

  if (pick.developer === 'camera_raw') {
    const r = await hooks.cameraRaw!(a);
    if (r.isError) return r;
    const report = developerReport(pick, DEVELOPER_LABEL.camera_raw, undefined);
    return addReport(r, report);
  }

  const develop = parseDevelop({
    developer: pick.developer,
    white_balance: a.white_balance === 'auto' ? 'auto' : 'camera',
    ...(a.exposure !== undefined ? { exposure: a.exposure } : {}),
    ...(a.highlight_recovery !== undefined ? { highlights: a.highlight_recovery } : {}),
    ...(pick.developer !== 'libraw' && a.use_sidecar !== false && sidecars[pick.developer]
      ? { use_sidecar: true }
      : {}),
    ...(a.lens_profile === true ? { lens_correction: true } : {}),
  });
  if ('problem' in develop) {
    // The checker speaks the old field names; say the verb's.
    const names: Record<string, string> = {
      highlights: 'highlight_recovery',
      lens_correction: 'lens_profile',
    };
    const problem = develop.problem.replace(/"(\w+)"/g, (_m, k: string) => `"${names[k] ?? k}"`);
    const field = /"(\w+)"/.exec(problem)?.[1];
    throw new VerbError(problem, 'bad_input', { fields: field ? [field] : [] });
  }
  const bits = a.bit_depth === 8 ? 8 : 16;
  try {
    return await withDevelopedRaw(
      { tools: m.libraw, discover: m.discover, ...(m.run ? { run: m.run } : {}) },
      path,
      develop,
      bits === 16,
      async (out, camera, developed) => {
        // The editor names the document after its file: the photo's name, not the developer's.
        const named = join(dirname(out), `${basename(path, extname(path))}${extname(out)}`);
        await rename(out, named);
        // The editor reports the path it resolved (macOS's /private/var, Windows' long names).
        const tiff = await realpath(named);
        const opened = await hooks.openTiff(tiff);
        if (opened.isError) return opened;
        const report = developerReport(
          pick,
          developed.decoder,
          developed.sidecar ? sidecars[pick.developer as 'darktable' | 'rawtherapee'] : undefined
        );
        const cam = [camera.make, camera.model].filter(Boolean).join(' ');
        const doc = String(sc(opened).document ?? '');
        const r: ToolResult = {
          content: [
            {
              type: 'text',
              text: `Developed ${cam ? `the ${cam} raw` : 'the raw'} at ${bits} bits and opened it in ${hooks.label ?? labelOf(editor)}${doc ? ` as ${doc}` : ''}.`,
            },
          ],
          structuredContent: {
            ...sc(opened),
            bit_depth: bits,
            ...(cam ? { camera: cam } : {}),
            settings: {
              ...(pick.developer === 'darktable'
                ? {}
                : {
                    white_balance: develop.whiteBalance === 'auto' ? 'auto' : 'as_shot',
                    exposure: develop.exposure,
                    highlight_recovery: develop.highlights,
                  }),
              ...(develop.lensCorrection ? { lens_profile: true } : {}),
            },
          },
        };
        return addReport(r, report);
      }
    );
  } catch (e) {
    if (e instanceof RawError) {
      throw new VerbError(
        `${rawErrorSentence(e)} (${DEVELOPER_LABEL[pick.developer]})`,
        e.kind === 'not_installed' ? 'unsupported_field' : 'edit_failed',
        { editor, developer: pick.developer }
      );
    }
    throw e;
  }
}

/**
 * open_photo in Photoshop: Camera Raw opened the raw with its defaults or its sidecar. Name it, and
 * the developers that could redo it.
 */
export function withCameraRawReport(r: ToolResult): ToolResult {
  if (r.isError || sc(r).already_open === true) return r;
  const others = installedDevelopers(machine()).map((d) => d.id);
  return addReport(
    r,
    developerReport(
      { developer: 'camera_raw', reason: 'editor', passedOver: [], others },
      DEVELOPER_LABEL.camera_raw,
      undefined
    )
  );
}

function addReport(
  r: ToolResult,
  report: { text: string; record: Record<string, unknown> }
): ToolResult {
  return {
    ...r,
    content: [...(r.content ?? []), { type: 'text', text: report.text }],
    structuredContent: { ...sc(r), raw_developer: report.record },
  };
}

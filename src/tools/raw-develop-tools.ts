/**
 * ps_develop_raw (raw-FILE develop via a Camera Raw sidecar).
 *
 * Distinct from `ps_apply_camera_raw`, which drives the Camera Raw *Filter* on
 * already-rasterised pixels. A filter cannot change layer dimensions, so Adobe
 * disables the geometry panel there and silently discards the Upright and
 * Perspective keys it otherwise accepts. This tool develops the raw FILE
 * instead, which is the only route to geometry, crop, lens correction, and
 * Camera Raw's own Auto.
 *
 * The mechanism is Camera Raw's own persistence format: write a `.xmp` sidecar
 * beside the raw, then open the raw. No dialog, no UI automation, and the
 * develop itself costs one file write rather than a Photoshop round trip.
 *
 * Three behaviours worth knowing before changing anything here:
 *
 *  - **A sidecar is somebody's work.** A raw that already has one is already
 *    developed. mode=adjust merges and is the default; mode=apply replaces and
 *    is the one that discards. Either way the previous sidecar is backed up
 *    first, and blocks we do not manage (AI masks, Looks, point colours) are
 *    copied through byte-for-byte by the merger — they carry integrity digests
 *    that Camera Raw validates.
 *
 *  - **A sidecar cannot reach an already-open document.** Opening rasterises;
 *    the develop settings were consumed at that moment. So this refuses to
 *    write behind an open document unless `force_reopen` says to close it,
 *    which would discard unsaved edits.
 *
 *  - **Out-of-range values vanish silently** in Camera Raw, so the shared
 *    registry refuses them rather than passing them through. That check lives
 *    in `mergeCrsIntoSidecar`, not here.
 */
import { readFile, writeFile, copyFile, access, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { validateArgs, type JsonSchemaObject, type JsonSchemaProperty } from '../utils/validate.js';
import { toolErrorResult } from '../utils/tool-helpers.js';
import { requireLocalPath } from '../utils/local-path.js';
import {
  CRS_FIELDS,
  SIDECAR_DEVELOPABLE_EXTENSIONS,
  isCrsCurve,
  isCrsField,
  applyCrsCoherence,
  describeSidecar,
  mergeCrsIntoSidecar,
  readPresetChanges,
  type CrsChanges,
  type CrsGroup,
} from '../utils/xmp-crs.js';

/** The cross-module broker — `host.invokeTool`. */
export type InvokeTool = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

/** Re-exported so the tool's own tests can reach it; defined in xmp-crs. */
export { SIDECAR_DEVELOPABLE_EXTENSIONS };

/**
 * Where Camera Raw keeps user presets. Presets are organised into group
 * subfolders, so the search is recursive.
 *
 * `EDITMAMEI_ACR_SETTINGS_DIR` overrides it — the escape hatch for a
 * non-default Adobe install, and what makes the listing testable without
 * writing into the user's real Camera Raw configuration.
 */
export function presetRoot(): string {
  const override = process.env.EDITMAMEI_ACR_SETTINGS_DIR;
  if (override) return override;
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Adobe', 'CameraRaw', 'Settings');
  }
  const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'Adobe', 'CameraRaw', 'Settings');
}

export interface PresetEntry {
  /** The preset's own display name, when it declares one. */
  readonly name: string;
  /** The filename stem — what Camera Raw usually, but not always, names it. */
  readonly file: string;
  readonly group?: string;
  readonly path: string;
}

/** A preset's display name lives in a nested `<crs:Name><rdf:Alt>` element,
 *  not an attribute, so it needs its own read. */
function displayName(xmp: string, tag: 'Name' | 'Group'): string | undefined {
  const m = new RegExp(`<crs:${tag}>[\\s\\S]*?<rdf:li[^>]*>([^<]*)</rdf:li>`).exec(xmp);
  return m ? m[1].trim() || undefined : undefined;
}

/** Walk the preset tree. Unreadable directories yield nothing rather than
 *  failing the call — a missing Camera Raw folder just means no presets. */
export async function listPresets(root = presetRoot()): Promise<PresetEntry[]> {
  const out: PresetEntry[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      let stats: Awaited<ReturnType<typeof stat>>;
      try {
        stats = await stat(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.toLowerCase().endsWith('.xmp')) {
        let xmp: string;
        try {
          xmp = await readFile(full, 'utf8');
        } catch {
          continue;
        }
        const file = basename(entry, extname(entry));
        out.push({
          name: displayName(xmp, 'Name') ?? file,
          file,
          group: displayName(xmp, 'Group'),
          path: full,
        });
      }
    }
  }
  await walk(root, 0);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** An absolute, UNC-style or `~/` preset: a file to read, not a name to look up. */
function isPathShaped(preset: string): boolean {
  return isAbsolute(preset) || /^[\\/]{2}/.test(preset) || /^~[\\/]/.test(preset);
}

/**
 * Resolve `preset` to a file: a path to an `.xmp` must be a local file (the
 * local-path guard refuses network shares), anything else is matched
 * case-insensitively against each preset's display name and then its filename.
 *
 * An ambiguous name is refused rather than guessed — two presets sharing a
 * name in different groups is ordinary, and silently picking one would apply
 * a look the user did not ask for.
 */
export async function resolvePreset(preset: string): Promise<PresetEntry> {
  if (isPathShaped(preset) && preset.toLowerCase().endsWith('.xmp')) {
    const presetPath = requireLocalPath('preset', preset);
    try {
      await access(presetPath);
    } catch {
      throw new Error(`Preset file not found: ${presetPath}`);
    }
    const xmp = await readFile(presetPath, 'utf8');
    const file = basename(presetPath, extname(presetPath));
    return {
      name: displayName(xmp, 'Name') ?? file,
      file,
      group: displayName(xmp, 'Group'),
      path: presetPath,
    };
  }

  const all = await listPresets();
  const wanted = preset.trim().toLowerCase();
  let hits = all.filter((p) => p.name.toLowerCase() === wanted);
  if (hits.length === 0) hits = all.filter((p) => p.file.toLowerCase() === wanted);
  // "Group/Name" picks one of several presets that share a name.
  const slash = wanted.lastIndexOf('/');
  if (hits.length === 0 && slash > 0) {
    const group = wanted.slice(0, slash).trim();
    const name = wanted.slice(slash + 1).trim();
    hits = all.filter(
      (p) =>
        (p.group ?? '').toLowerCase() === group &&
        (p.name.toLowerCase() === name || p.file.toLowerCase() === name)
    );
  }

  if (hits.length === 0) {
    const known = all.length
      ? ` Available: ${all.map((p) => p.name).join(', ')}.`
      : ` No presets found in ${presetRoot()}.`;
    throw new Error(`No Camera Raw preset named '${preset}'.${known}`);
  }
  if (hits.length > 1) {
    // Group/Name only helps when each match sits in a group of its own.
    const groups = new Set(hits.map((p) => (p.group ?? '').toLowerCase()));
    const byGroup =
      groups.size === hits.length && !groups.has('')
        ? `Name it with its group instead: ${hits.map((p) => `'${p.group}/${p.name}'`).join(', ')}.`
        : 'Pass the path of its .xmp file instead (mode=list_presets lists them).';
    throw new Error(
      `'${preset}' matches ${hits.length} presets (${hits.map((p) => p.group ?? '(no group)').join(', ')}). ${byGroup}`
    );
  }
  return hits[0];
}

const GROUP_BLURB: Record<CrsGroup, string> = {
  basic:
    'Tone and colour: exposure, contrast, highlights/shadows/whites/blacks, presence, white balance.',
  auto: "Camera Raw's own Auto. Sets the tone sliders it judges appropriate for this frame.",
  geometry:
    'Perspective and levelling. UNREACHABLE from the Camera Raw Filter — this is the only route to it. `upright` is auto-detection: a frame with no detectable geometry is legitimately left unchanged.',
  crop: 'Crop box in normalised 0-1 coordinates, plus a straighten angle. Changes the opened document dimensions.',
  lens: 'Lens profile correction and manual distortion. Also unreachable from the Filter.',
  detail: 'Sharpening and noise reduction.',
  hsl: 'Per-colour hue / saturation / luminance.',
  split_tone: 'Split toning — shadow and highlight hue + saturation.',
  effects: 'Post-crop vignette and grain.',
  bw: 'Black and white conversion and its channel mixer.',
  profile:
    'Camera profile by name (e.g. "Camera Landscape"). Creative Looks do not resolve by name and are not offered.',
  curve: 'Tone curves — see the top-level `curve` parameter.',
};

/** A `description` key only when there is one: a schema never carries `undefined` (an MCP client
 *  that validates tools/list as JSON refuses the whole list over one). */
function described(note: string | undefined): { description?: string } {
  return note ? { description: note } : {};
}

/** Build the per-group object schema straight from the shared registry, so the
 *  advertised surface cannot drift from what the writer accepts. */
function groupSchema(group: CrsGroup): JsonSchemaProperty {
  const properties: Record<string, JsonSchemaProperty> = {};
  for (const [name, spec] of Object.entries(CRS_FIELDS)) {
    if (spec.group !== group) continue;
    if (spec.format === 'bool') {
      properties[name] = { type: 'boolean', ...described(spec.note) } as JsonSchemaProperty;
    } else if (spec.format === 'text') {
      properties[name] = {
        type: 'string',
        ...(spec.values ? { enum: [...spec.values] } : {}),
        ...described(spec.note),
      } as JsonSchemaProperty;
    } else {
      properties[name] = {
        type: 'number',
        ...(spec.min !== undefined ? { minimum: spec.min } : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
        ...described(spec.note),
      } as JsonSchemaProperty;
    }
  }
  return { type: 'object', description: GROUP_BLURB[group], properties } as JsonSchemaProperty;
}

const CURVE_POINTS: JsonSchemaProperty = {
  type: 'array',
  description: 'Curve as [input, output] pairs, each 0-255, ordered by input.',
  items: { type: 'array', items: { type: 'number' } },
} as JsonSchemaProperty;

const DEVELOP_SCHEMA: JsonSchemaObject = {
  type: 'object',
  properties: {
    file_path: {
      type: 'string',
      description: 'Absolute path to the raw file. Required for every mode except list_presets.',
    },
    mode: {
      type: 'string',
      enum: ['read', 'adjust', 'apply', 'list_presets'],
      default: 'adjust',
      description:
        "read: report the develop settings currently on the file, touching nothing. adjust: merge your changes over what is already there (safe default). apply: write a FRESH sidecar containing only what you pass — this discards the whole previous sidecar, including any AI masks, Look, and the camera/EXIF metadata it carried, not just the develop sliders. The previous file is backed up first. list_presets: enumerate the user's Camera Raw presets — needs no file_path.",
    },
    preset: {
      type: 'string',
      description:
        "A Camera Raw preset to apply as the base, by display name (from mode=list_presets), as 'Group/Name' when two share a name, or by absolute .xmp path. Explicit settings you also pass layer OVER it. The preset's tone settings and its Look are applied; a preset containing local/AI-mask adjustments cannot have those honoured, and the result names them under settings_skipped rather than dropping them quietly.",
    },
    open_after: {
      type: 'boolean',
      default: true,
      description:
        'Open the developed raw in Photoshop afterwards. Set false to author settings for a batch without opening anything.',
    },
    force_reopen: {
      type: 'boolean',
      default: false,
      description:
        'If the raw is already open, close it first so the new develop takes. This DISCARDS unsaved edits in that document — without it, an already-open file is refused.',
    },
    bit_depth: {
      type: 'number',
      enum: [8, 16],
      description:
        'Open-time bits per channel. Prefer 16 for heavy gradients; depth cannot be changed later without flattening.',
    },
    basic: groupSchema('basic'),
    auto: groupSchema('auto'),
    geometry: groupSchema('geometry'),
    crop: groupSchema('crop'),
    lens: groupSchema('lens'),
    detail: groupSchema('detail'),
    hsl: groupSchema('hsl'),
    split_tone: groupSchema('split_tone'),
    effects: groupSchema('effects'),
    bw: groupSchema('bw'),
    profile: groupSchema('profile'),
    curve: {
      type: 'object',
      description: 'Tone curves. Each is a list of [input, output] pairs in 0-255.',
      properties: {
        curve: CURVE_POINTS,
        curve_red: CURVE_POINTS,
        curve_green: CURVE_POINTS,
        curve_blue: CURVE_POINTS,
      },
    } as JsonSchemaProperty,
  },
  // file_path is NOT declared required: list_presets has no file to target.
  // The handler enforces it for every other mode with a named error, which
  // reads better than a conditional schema and keeps the shape flat.
};

/**
 * The scalar groups, as an exhaustive record rather than a list.
 *
 * `Record<Exclude<CrsGroup, 'curve'>, true>` makes a missing group a COMPILE
 * error. As a plain array, adding a group to `CrsGroup` and to the schema
 * while forgetting it here would advertise the group and then silently never
 * collect anything the caller put in it. `curve` is excluded because curves
 * travel as child elements on their own top-level parameter, not as a bag of
 * scalars.
 */
const SCALAR_GROUPS: Record<Exclude<CrsGroup, 'curve'>, true> = {
  basic: true,
  auto: true,
  geometry: true,
  crop: true,
  lens: true,
  detail: true,
  hsl: true,
  split_tone: true,
  effects: true,
  bw: true,
  profile: true,
};

const GROUP_KEYS = Object.keys(SCALAR_GROUPS) as Array<Exclude<CrsGroup, 'curve'>>;

/**
 * Names inside a group bag that no field answers to.
 *
 * Must run on the RAW arguments: `validateArgs` builds each nested object from
 * the schema's DECLARED properties only, so an undeclared key is dropped
 * before the handler ever sees it. Without this check a misspelled setting is
 * silently ignored whenever a correctly-spelled one accompanies it — the
 * caller gets a written sidecar, a settings echo, and not the edit they asked
 * for.
 */
export function unknownGroupKeys(rawArgs: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const group of GROUP_KEYS) {
    const bag = rawArgs[group];
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) continue;
    for (const name of Object.keys(bag as Record<string, unknown>)) {
      if (!isCrsField(name) || CRS_FIELDS[name].group !== group) {
        out.push(`${group}.${name}`);
      }
    }
  }
  const curveBag = rawArgs.curve;
  if (curveBag && typeof curveBag === 'object' && !Array.isArray(curveBag)) {
    for (const name of Object.keys(curveBag as Record<string, unknown>)) {
      if (!isCrsCurve(name)) out.push(`curve.${name}`);
    }
  }
  return out;
}

/** Flatten the grouped arguments into the flat shape the writer takes. */
export function collectChanges(args: Record<string, unknown>): CrsChanges {
  const fields: Record<string, number | boolean | string> = {};
  for (const group of GROUP_KEYS) {
    const bag = args[group];
    if (!bag || typeof bag !== 'object') continue;
    for (const [name, value] of Object.entries(bag as Record<string, unknown>)) {
      if (value !== undefined) fields[name] = value as number | boolean | string;
    }
  }
  const curves: Record<string, ReadonlyArray<readonly [number, number]>> = {};
  const curveBag = args.curve;
  if (curveBag && typeof curveBag === 'object') {
    for (const [name, value] of Object.entries(curveBag as Record<string, unknown>)) {
      if (value !== undefined && isCrsCurve(name)) {
        curves[name] = value as ReadonlyArray<readonly [number, number]>;
      }
    }
  }
  return { fields, curves };
}

/**
 * Where Camera Raw looks for the sidecar: the basename with its extension
 * replaced by `.xmp` (NOT the full filename plus `.xmp`).
 *
 * An existing sidecar's case is matched exactly rather than assumed. On a
 * case-sensitive volume, writing `26.xmp` next to an existing `26.XMP` would
 * leave the old one authoritative and the new one ignored — the edit would
 * appear to do nothing.
 */
export async function resolveSidecarPath(rawPath: string): Promise<string> {
  const dir = dirname(rawPath);
  const stem = basename(rawPath, extname(rawPath));
  const preferred = join(dir, `${stem}.xmp`);
  try {
    const entries = await readdir(dir);
    const match = entries.find((e) => e.toLowerCase() === `${stem}.xmp`.toLowerCase());
    if (match) return join(dir, match);
  } catch {
    // Unreadable directory: fall through to the conventional name and let the
    // write itself produce the real error.
  }
  return preferred;
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** Names of documents Photoshop currently has open, lowercased for comparison. */
interface OpenDoc {
  readonly name?: string;
  readonly id?: number;
  readonly path?: string;
}

/**
 * Find the open document backing `filePath`, if Photoshop has one.
 *
 * FAILS CLOSED. A broker error, an error result, or a shape we do not
 * recognise all raise — they must not be read as "nothing is open", because
 * that turns the guard into a silent write behind an open document, which is
 * precisely the no-op this tool exists to prevent.
 */
async function findOpenDocument(invokeTool: InvokeTool, filePath: string): Promise<OpenDoc | null> {
  let listed;
  try {
    listed = await invokeTool('ps_document', { op: 'list' });
  } catch (error) {
    throw new Error(
      `Could not check whether ${basename(filePath)} is already open (${error instanceof Error ? error.message : String(error)}). ` +
        `Refusing to write a sidecar blind: if the file were open, the develop would silently not apply.`,
      { cause: error }
    );
  }
  if (listed.isError) {
    throw new Error(
      `Could not check whether ${basename(filePath)} is already open — ps_document reported an error. ` +
        `Refusing to write a sidecar blind.`
    );
  }
  const sc = listed.structuredContent as { documents?: OpenDoc[] } | undefined;
  if (!sc || !Array.isArray(sc.documents)) {
    throw new Error(
      `Could not read the open-document list while checking ${basename(filePath)}. Refusing to write a sidecar blind.`
    );
  }
  const target = filePath.replace(/\\/g, '/');
  const norm = (d: OpenDoc) => (d.path ?? '').replace(/\\/g, '/');

  // Exact first — right on every volume.
  const exact = sc.documents.find((d) => norm(d) === target);
  if (exact) return exact;

  // Then case-folded, on EVERY platform. Case sensitivity is a property of the
  // volume, not the OS: Windows/NTFS folds, default macOS APFS folds too, and
  // case-sensitive APFS/ext4 do not. Guessing from the OS is wrong both ways,
  // which openDocumentPipeline learned the hard way and answers by probing the
  // filesystem.
  //
  // Here the asymmetry settles it without a probe. A false POSITIVE refuses a
  // write and tells the user why — annoying, recoverable, and only on a
  // case-sensitive volume holding two files differing solely in case. A false
  // NEGATIVE writes a sidecar behind an open document, which applies nothing
  // and reports success. Prefer the refusal.
  return sc.documents.find((d) => norm(d).toLowerCase() === target.toLowerCase()) ?? null;
}

export function createRawDevelopTools(invokeTool: InvokeTool): ToolDefinition[] {
  return [
    {
      tool: {
        name: 'ps_develop_raw',
        description:
          "Develop a RAW FILE (CR2/NEF/ARW/DNG/HEIC…) before it is opened, by writing Camera Raw settings to its sidecar. This is the ONLY route to geometry — Upright/levelling, perspective, crop-with-straighten and lens-profile correction — none of which the Camera Raw Filter can reach, and none of which Photoshop exposes anywhere else. Also gives you Camera Raw's real Auto, and applies the user's own saved Camera Raw presets — mode=list_presets to see them, then pass `preset`, and any explicit settings you also pass layer over it. mode=adjust (default) merges over the file's existing develop and preserves AI masks and Looks untouched; mode=apply replaces it; mode=read reports what is there without changing anything. Use this for the develop pass on a raw source, and ps_apply_camera_raw for re-editable Filter work on an already-open document.",
        inputSchema: DEVELOP_SCHEMA,
        outputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string' },
            sidecar_path: { type: 'string' },
            sidecar_created: {
              type: 'boolean',
              description: 'True when no sidecar existed before and one was authored.',
            },
            backup_path: {
              type: 'string',
              description: 'Where the previous sidecar was copied before being modified.',
            },
            preset: {
              type: 'object',
              description:
                'Present when a preset was applied: which one, the settings taken from it, the blocks carried across intact, and — under settings_skipped — any part of it that could NOT be honoured. A preset that reports settings_skipped was applied PARTIALLY; say so rather than treating it as a clean apply.',
            },
            presets: {
              type: 'array',
              description:
                "mode=list_presets: the user's Camera Raw presets, with name, group and path.",
              items: { type: 'object' },
            },
            preset_root: {
              type: 'string',
              description: 'mode=list_presets: the folder that was searched.',
            },
            settings_written: {
              type: 'object',
              description:
                'The develop fields now on the file, read back from the sidecar that was written. This is what to verify against — not a success flag.',
            },
            opened: { type: 'boolean' },
            document: { type: 'object', description: 'The ps_open_document result, when opened.' },
            warning: {
              type: 'string',
              description:
                "Present when something needs the caller's attention, e.g. nothing was changed.",
            },
          },
        },
        annotations: {
          title: 'Develop RAW file (Camera Raw sidecar)',
          readOnlyHint: false,
          // Destructive: it overwrites a settings file sitting next to the
          // user's original photograph, and with force_reopen it closes a
          // document discarding unsaved edits. Hosts use this flag to decide
          // whether to confirm, so understating it removes the user's chance
          // to say no.
          destructiveHint: true,
          // Not idempotent: mode=adjust merges over whatever is already there,
          // so the same call twice does not give the same result as once.
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: async (args) => developRawHandler(invokeTool, args),
    },
  ];
}

async function developRawHandler(
  invokeTool: InvokeTool,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const stray = unknownGroupKeys(rawArgs);
    if (stray.length > 0) {
      throw new Error(
        `Unknown develop setting(s): ${stray.join(', ')}. ` +
          `A misspelled name would otherwise be dropped silently and the edit would not happen. ` +
          `Valid names for each group are in this tool's input schema.`
      );
    }
    const args = validateArgs(DEVELOP_SCHEMA, rawArgs);
    const mode = (args.mode as string | undefined) ?? 'adjust';
    const openAfter = (args.open_after as boolean | undefined) ?? true;
    const forceReopen = (args.force_reopen as boolean | undefined) ?? false;
    const bitDepth = args.bit_depth as number | undefined;
    const presetRef = args.preset as string | undefined;

    if (mode === 'list_presets') {
      const presets = await listPresets();
      return result({
        mode,
        preset_root: presetRoot(),
        presets: presets.map((p) => ({ name: p.name, group: p.group, path: p.path })),
        opened: false,
        ...(presets.length === 0
          ? {
              warning: `No Camera Raw presets found in ${presetRoot()}. Presets saved in Camera Raw appear here; a preset file can also be passed to 'preset' by absolute path.`,
            }
          : {}),
      });
    }

    if (typeof args.file_path !== 'string' || args.file_path.length === 0) {
      throw new Error(`file_path is required for mode='${mode}'.`);
    }
    // Absolute is also required because a relative path would resolve against the server's
    // working directory for the sidecar write while Photoshop reports absolute paths, so the
    // already-open check would compare two different things and miss.
    const filePath = requireLocalPath('file_path', args.file_path).replace(/\\/g, '/');

    if (!(await exists(filePath))) {
      throw new Error(`File not found: ${filePath}`);
    }
    const ext = extname(filePath).replace('.', '').toLowerCase();
    if (!(SIDECAR_DEVELOPABLE_EXTENSIONS as readonly string[]).includes(ext)) {
      const heicNote =
        ext === 'heic' || ext === 'heif'
          ? `Photoshop opens HEIC through a path that never reads a Camera Raw sidecar — measured, a sidecar changes nothing at all. `
          : `Camera Raw settings have no effect on an already-rendered file. `;
      throw new Error(
        `ps_develop_raw develops camera raw files (${SIDECAR_DEVELOPABLE_EXTENSIONS.join(', ')}); '${ext}' is not one of them. ` +
          heicNote +
          `Open it and use ps_apply_camera_raw on the document instead.`
      );
    }

    const sidecarPath = await resolveSidecarPath(filePath);
    const hadSidecar = await exists(sidecarPath);
    const existing = hadSidecar ? await readFile(sidecarPath, 'utf8') : null;

    if (mode === 'read') {
      const payload = {
        mode,
        sidecar_path: sidecarPath,
        sidecar_created: false,
        settings_written: existing ? describeSidecar(existing) : {},
        opened: false,
        ...(hadSidecar
          ? {}
          : { warning: 'No sidecar exists yet, so this raw is still at its as-shot defaults.' }),
      };
      return result(payload);
    }

    const explicit = collectChanges(args);
    let changes: CrsChanges = explicit;
    let presetInfo: Record<string, unknown> | undefined;

    if (presetRef) {
      const entry = await resolvePreset(presetRef);
      const imported = readPresetChanges(await readFile(entry.path, 'utf8'));
      // Explicit settings layer OVER the preset — the preset is the base you
      // then correct, not an override of what the caller just asked for.
      changes = {
        fields: { ...imported.changes.fields, ...explicit.fields },
        curves: explicit.curves,
        blocks: imported.changes.blocks,
      };
      presetInfo = {
        name: entry.name,
        path: entry.path,
        ...(entry.group ? { group: entry.group } : {}),
        settings_applied: imported.applied,
        blocks_carried: imported.carried,
        ...(imported.skipped.length ? { settings_skipped: imported.skipped } : {}),
      };
    }

    const nothingAsked =
      Object.keys(changes.fields ?? {}).length === 0 &&
      Object.keys(changes.curves ?? {}).length === 0 &&
      Object.keys(changes.blocks ?? {}).length === 0;
    if (nothingAsked) {
      throw new Error(
        'No develop settings were given. Pass a preset, or at least one group (basic, geometry, crop, lens, detail, hsl, split_tone, effects, bw, profile, auto, curve), or use mode=read to inspect.'
      );
    }

    // Complete settings Camera Raw would otherwise ignore, and note it. Only
    // fields the CALLER typed can raise the contradiction refusal — Camera Raw
    // writes Temperature next to WhiteBalance="As Shot" in its own presets.
    const coherent = applyCrsCoherence(changes, new Set(Object.keys(explicit.fields ?? {})));

    // Build the new sidecar BEFORE anything destructive happens. This is where
    // the settings are validated, and a validation failure must not arrive
    // after a document has already been closed and its edits discarded.
    // mode=apply deliberately drops the existing develop; mode=adjust merges.
    const merged = mergeCrsIntoSidecar(mode === 'apply' ? null : existing, coherent.changes);

    // A sidecar cannot reach a document Photoshop has already rasterised.
    const openDoc = await findOpenDocument(invokeTool, filePath);
    if (openDoc) {
      if (!forceReopen) {
        throw new Error(
          `${basename(filePath)} is already open in Photoshop. Opening rasterises the raw, so a sidecar written now would not affect it. ` +
            `Close that document and retry, or pass force_reopen=true to close it here — which discards any unsaved edits in it.`
        );
      }
      // Name the target. ps_close_document closes the ACTIVE document by
      // default, which need not be this one — closing it would discard an
      // unrelated document's unsaved work AND leave the raw open, so the
      // develop would silently not apply either.
      const selector =
        openDoc.id !== undefined
          ? { id: openDoc.id }
          : openDoc.name !== undefined
            ? { name: openDoc.name }
            : null;
      if (!selector) {
        throw new Error(
          `${basename(filePath)} is open but Photoshop did not report a name or id for it, so it cannot be closed safely. Close it by hand and retry.`
        );
      }
      const closed = await invokeTool('ps_close_document', { ...selector, save: false });
      if (closed.isError) {
        throw new Error(
          `Could not close the open ${basename(filePath)} (${textOfResult(closed)}). Nothing was written — ` +
            `the develop would not have applied while the document stayed open.`
        );
      }
    }

    let backupPath: string | undefined;
    if (hadSidecar) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backupPath = `${sidecarPath}.${stamp}.bak`;
      await copyFile(sidecarPath, backupPath);
    }

    await writeFile(sidecarPath, merged, 'utf8');

    const payload: Record<string, unknown> = {
      mode,
      sidecar_path: sidecarPath,
      sidecar_created: !hadSidecar,
      ...(backupPath ? { backup_path: backupPath } : {}),
      ...(presetInfo ? { preset: presetInfo } : {}),
      ...(coherent.notes.length ? { settings_completed: coherent.notes } : {}),
      settings_written: describeSidecar(merged),
      opened: false,
    };

    if (openAfter) {
      const opened = await invokeTool('ps_open_document', {
        file_path: filePath,
        suppress_dialogs: true,
        ...(bitDepth !== undefined ? { bit_depth: bitDepth } : {}),
      });
      payload.opened = !opened.isError;
      payload.document = opened.structuredContent ?? {};
      if (opened.isError) {
        payload.warning = 'Settings were written, but opening the file failed — see `document`.';
      }
    }

    return result(payload);
  } catch (error) {
    return toolErrorResult('Error developing raw file', error);
  }
}

/** First text block of a ToolResult, for quoting a delegated tool's error. */
function textOfResult(r: ToolResult): string {
  const first = r.content?.find((c) => c.type === 'text');
  return first && 'text' in first ? String(first.text) : 'no detail reported';
}

function result(payload: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

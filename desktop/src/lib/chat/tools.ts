// Which engine tools the model is offered, and in what shape.
import type { ToolInfo } from './types';
import type { ToolSpec } from './types';
import { TOOL_GROUPS } from '../../../../src/core/tool-groups';
import { ESCAPE_HATCHES } from '../../../../src/verbs/verb-names';
import { isVerbSurface, verbTools } from './verbs';

/**
 * The verbs the chat may offer although the engine groups them with its runners. Each runs one built-in recipe chosen from
 * a short list, never steps from the call or from a saved recipe. An allowlist: a verb stays denied until it is named here.
 */
const BUILT_IN_RECIPES: ReadonlySet<string> = new Set(['apply_look', 'product_shot']);

/**
 * Tools that run code or other tools (the "automation" group, less BUILT_IN_RECIPES). The chat never offers them in any
 * mode and never runs them, whatever the model asks for: text a model read in a photo or a panel could steer it to one.
 */
export const CHAT_DENIED = new Set([
  // the engine's own automation group
  ...Object.entries(TOOL_GROUPS)
    .filter(([name, group]) => group === 'automation' && !BUILT_IN_RECIPES.has(name))
    .map(([name]) => name),
  // names the group does not list yet, kept as a precaution
  'execute_script',
  'gimp_execute_script',
  'gimp_run_script',
  'gimp_play_action',
  // The verb surface's runners, by name as well as through the group.
  'run_steps',
  'actions',
  'batch',
  // The engine's raw escape hatches stay out of the chat. list_folder is one on the engine's list but the chat's own
  // folder listing (it has its approval card and its folder grant), so it is the one that stays.
  ...ESCAPE_HATCHES.filter((n) => n !== 'list_folder'),
]);
const DENIED_SHAPE =
  /^(ps|gimp|pc)_.*(execute_script|run_script|play_action|batch|sequence|run_steps)/;

/** The only ones of them that a host may run all the same: each photo or step in them is held to its own rules. None runs code. */
export const HOST_MAY_ALLOW: ReadonlySet<string> = new Set(['batch', 'run_steps']);

export function isChatDenied(name: string): boolean {
  return CHAT_DENIED.has(name) || DENIED_SHAPE.test(name);
}

/** Plan: the assistant only looks and proposes. Edit: it may change the photo. */
export type WorkMode = 'plan' | 'edit';

/**
 * Whether a Plan-mode reply proposes an edit plan: a numbered list of at least two steps, or the "Go ahead" line the
 * plan prompt asks it to end with. An answer to a plain question ("what can you do?") is neither.
 */
export function isPlanReply(text: string): boolean {
  const steps = text.split(/\r?\n/).filter((l) => /^\s{0,3}\d{1,2}[.)]\s+\S/.test(l)).length;
  return steps >= 2 || /\bgo ahead\b/i.test(text);
}

/**
 * Tools plan mode needs that aren't marked read-only: listing (or switching) the open documents, and the mindset
 * planner. Neither changes a photo.
 */
const PLAN_TOOLS = new Set([
  'ps_document',
  'ps_plan_edit',
  'gimp_plan_edit',
  'plan_edit',
  'my_mindset',
]);

/** A tool that can't change the photo: marked read-only and not destructive, or one of PLAN_TOOLS. Plan mode runs only these. */
export function isLookOnly(
  tool: Partial<Pick<ToolInfo, 'name' | 'annotations'>> | undefined
): boolean {
  const a = tool?.annotations;
  if (a?.destructiveHint === true) return false;
  return a?.readOnlyHint === true || (!!tool?.name && PLAN_TOOLS.has(tool.name));
}

/**
 * Whether Plan mode refuses this call: the turn started in Plan mode, or the person switched to it since, and the tool
 * could change the photo. Every tool is offered in both modes (one tool list for the whole chat), so this check is what
 * keeps Plan mode look-only. A refused call is never asked about.
 */
export function planRefuses(
  tool: Partial<Pick<ToolInfo, 'name' | 'annotations'>> | undefined,
  runMode: WorkMode,
  currentMode: WorkMode
): boolean {
  return !isEditing(runMode, currentMode) && !isLookOnly(tool);
}

/**
 * Whether the person lets the chat edit: the turn started in Edit mode and they have not switched to Plan since. Choosing
 * Edit is the go-ahead, so a mindset's plan is asked for without its check-in.
 */
export function isEditing(runMode: WorkMode, currentMode: WorkMode): boolean {
  return runMode === 'edit' && currentMode === 'edit';
}

/**
 * Whether GIMP is the editor to drive. Photoshop is driven when its connection tool is there (a few ps_ utilities register
 * for every editor and must not decide it), unless GIMP's tools are there too and Photoshop is known not to be installed:
 * in Auto the engine registers Photoshop's tools without checking. Unknown (null) keeps Photoshop first.
 */
export function prefersGimp(
  toolNames: readonly string[],
  photoshopFound: boolean | null | undefined
): boolean {
  if (!toolNames.includes('gimp_ping')) return false;
  return !toolNames.includes('ps_ping') || photoshopFound === false;
}

/** A Photoshop-prefixed name that is editor-neutral: an older module's name for make_video, registered without Photoshop. */
export const NEUTRAL_PS = new Set(['ps_make_video']);

/**
 * Every tool the chat can offer, in the engine's order (families.ts sorts them into core and families): none the chat
 * denies, and only the editor the chat drives. GIMP's tools are left out when it works in Photoshop, and the Photoshop
 * tools that need Photoshop when it works in GIMP.
 */
export function chatTools(all: ToolInfo[], opts: { photoshopFound?: boolean | null } = {}): ToolInfo[] {
  const allowed = all.filter((t) => !isChatDenied(t.name));
  // On the verb surface the engine picks the editor: every verb, and none of the per-editor leftovers.
  if (isVerbSurface(all)) return verbTools(allowed);
  const gimp = prefersGimp(
    all.map((t) => t.name),
    opts.photoshopFound
  );
  return allowed.filter((t) =>
    gimp ? !t.name.startsWith('ps_') || NEUTRAL_PS.has(t.name) : !t.name.startsWith('gimp_')
  );
}

export interface ApprovalNeed {
  /** destructiveHint is true. */
  destructive: boolean;
  /** Asked every time, no "allow for this chat": destructive, open-world or path-taking tools. */
  everyTime: boolean;
  /** It reads a file outside the working folder and every folder allowed for this chat: asked in every mode. */
  outside?: boolean;
  /** It saves a file outside the allowed places: asked in every mode. */
  writeOutside?: boolean;
  /** It is told to replace an existing file (overwrite): asked in every mode. */
  overwrite?: boolean;
  /** It changes the settings file that is beside a raw photo already: asked in every mode, once per photo and chat. */
  sidecar?: boolean;
  /** It spends the person's Adobe credits: asked in every mode. */
  credits?: boolean;
  /** It puts a file of this computer into the person's account: asked in every mode. */
  toAccount?: boolean;
}

/**
 * A question "Allow all" never answers: a read or a save outside the allowed places, replacing or changing a file that
 * is there, spending credits, or sending a file to the person's account.
 */
export const alwaysAsks = (
  need:
    | Pick<ApprovalNeed, 'outside' | 'writeOutside' | 'overwrite' | 'sidecar' | 'credits' | 'toAccount'>
    | null
    | undefined
): boolean =>
  !!need &&
  (need.outside === true ||
    need.writeOutside === true ||
    need.overwrite === true ||
    need.sidecar === true ||
    need.credits === true ||
    need.toAccount === true);

/**
 * Argument names that point at a file or folder, in any call. A call that carries one asks every time. Includes the
 * optional ones (a LUT file, a displacement map, a sky image, a Camera Raw preset) that tools such as the adjustment,
 * filter, sky and raw tools take beside everyday arguments; a test checks this list against the engine's own path checks.
 */
export const PATH_ARGS = [
  'file_path',
  'path',
  'output_path',
  'source',
  'sources',
  'out',
  'cl_lut_name',
  'lut',
  'map_path',
  'sky_file',
  'preset',
  'files',
  'audio',
];

/** The names a tool takes only to point at a file (its whole job): a tool whose schema has one always asks. */
const SCHEMA_PATH_ARGS = ['file_path', 'path', 'output_path', 'source', 'sources', 'out'];

/** The app's own tools for the photos in the person's account (cloud-photos.ts). */
export const FIND_PHOTOS_TOOL = 'find_cloud_photos';
export const GET_PHOTO_TOOL = 'get_cloud_photo';
export const ADD_PHOTO_TOOL = 'add_to_cloud_photos';

/** The engine's folder listing tool: its approval card offers "Allow this folder for this chat". */
export const LIST_FOLDER_TOOL = 'list_folder';

/**
 * For a folder the person allowed, per tool: `reads`, the arguments through which it only READS a file, and `other`,
 * every other argument it takes (none of them a file or an address). A call skips the path question only when every
 * argument it carries is one of these and every file it reads lies in an allowed folder, so an argument added to a tool
 * later, an output path, or a tool not listed here still asks.
 */
export const FOLDER_CALLS: Record<string, { reads: readonly string[]; other: readonly string[] }> =
  {
    [LIST_FOLDER_TOOL]: { reads: ['path'], other: ['find', 'kind', 'sheet', 'page'] },
    // The verb surface's names. `editor_options` is in none of these: a call that carries it asks.
    open_photo: { reads: ['file_path'], other: ['bit_depth', 'editor'] },
    place_image: {
      reads: ['file_path'],
      other: [
        'op',
        'label',
        'from_document',
        'region',
        'at',
        'width_px',
        'height_px',
        'scale_percent',
        'shadow',
        'name',
        'group',
        'document',
        'editor',
      ],
    },
    ps_open_document: { reads: ['file_path'], other: ['suppress_dialogs', 'bit_depth'] },
    gimp_open_document: { reads: ['file_path'], other: ['precision'] },
    ps_place_image: { reads: ['file_path'], other: ['x', 'y', 'width_percent', 'height_percent'] },
    gimp_place_image: {
      reads: ['file_path'],
      other: ['image', 'x', 'y', 'width', 'height', 'name', 'parent_group', 'position'],
    },
    // The page itself can load only its slots, data: images and pinned fonts (the engine refuses anything else).
    make_graphic: {
      reads: ['slots'],
      other: ['op', 'html', 'width', 'height', 'scale', 'ppi', 'photos', 'live', 'fonts', 'words', 'editor'],
    },
    // `audio` is a list of tracks, each {file, start, volume, ...}: its `file` is read.
    make_video: {
      reads: ['files', 'audio'],
      other: [
        'op',
        'html',
        'script',
        'duration',
        'format',
        'fps',
        'bpm',
        'kit',
        'sharp',
        'motion_blur',
        'photos',
        'editor',
        'data',
        'times',
        'document',
      ],
    },
  };

/**
 * The file paths a call reads, when a folder grant could cover it: null when the tool is not in FOLDER_CALLS, the call
 * carries an argument the tool's entry does not name, or a read argument nests deeper than a map or list of paths.
 */
export function folderReadPaths(name: string, args: Record<string, unknown>): string[] | null {
  const spec = FOLDER_CALLS[name];
  if (!spec) return null;
  if (Object.keys(args).some((k) => !spec.reads.includes(k) && !spec.other.includes(k)))
    return null;
  const out: string[] = [];
  return spec.reads.every(
    (n) => typeof args[n] === 'number' || typeof args[n] === 'boolean' || collectPaths(args[n], out)
  )
    ? out
    : null;
}

/**
 * Adds the paths a read argument holds to `out`: a path, a list or map of paths, or a list of objects such as sound
 * tracks ({file, start, volume}) whose `file` is a path and whose other fields are numbers or switches. False when it
 * holds anything else, so the call cannot be checked and asks.
 */
function collectPaths(v: unknown, out: string[]): boolean {
  if (typeof v === 'string') return out.push(v) > 0;
  if (v === undefined || v === null) return true;
  if (typeof v !== 'object') return false;
  return Object.values(v).every((x) => {
    if (typeof x === 'string') return out.push(x) > 0;
    if (x === undefined || x === null) return true;
    if (typeof x !== 'object' || Array.isArray(x) || !Array.isArray(v)) return false;
    return Object.entries(x).every(([k, y]) =>
      k === 'file'
        ? typeof y === 'string' && out.push(y) > 0
        : y === null || typeof y === 'number' || typeof y === 'boolean'
    );
  });
}

const isWindowsPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p);

/**
 * Whether a resolved path is the folder or inside it, with no hidden part (".ssh", ".config") below the folder. Both
 * are resolved paths (links followed). Windows paths compare without case.
 */
export function insideFolder(path: string, folder: string): boolean {
  const win = isWindowsPath(folder);
  const norm = (s: string) => (win ? s.replace(/\//g, '\\').toLowerCase() : s);
  const f = norm(folder).replace(/[\\/]+$/, '');
  const p = norm(path);
  if (p !== f && !p.startsWith(f + (win ? '\\' : '/'))) return false;
  return !p
    .slice(f.length)
    .split(/[\\/]/)
    .some((part) => part.startsWith('.'));
}

/** Whether two paths name the same place as written: separators and a trailing slash aside, and case aside on Windows. */
export function samePath(a: string, b: string): boolean {
  const win = isWindowsPath(a) || isWindowsPath(b);
  const norm = (s: string) => {
    const t = s.replace(/[\\/]+/g, '/').replace(/\/$/, '');
    return win ? t.toLowerCase() : t;
  };
  return norm(a) === norm(b);
}

/**
 * A folder that may be allowed (or be the working folder): a full path at least two levels below the drive or the root,
 * with no "." or ".." part, never a mount point such as /Volumes/USB or /media/me/USB, and never the person's home
 * folder or a folder above it, under any of its names (homeAliases). So never a whole drive, C:/Users or the home
 * folder itself.
 */
export function grantableFolder(
  folder: string,
  home: string | readonly string[] | null = null
): boolean {
  if (!isWindowsPath(folder) && !folder.startsWith('/')) return false;
  const all = folder.split(/[\\/]/);
  if (all.some((part) => part === '..' || part === '.')) return false;
  const parts = all.filter(Boolean);
  if (parts.length - (isWindowsPath(folder) ? 1 : 0) < 2) return false;
  if (mountRoot(parts, isWindowsPath(folder))) return false;
  // The same disk under macOS's data volume: /System/Volumes/Data/Volumes/USB is /Volumes/USB.
  if (
    parts.length > 3 &&
    parts[0] === 'System' &&
    parts[1] === 'Volumes' &&
    parts[2] === 'Data' &&
    mountRoot(parts.slice(3), false)
  )
    return false;
  const homes = (typeof home === 'string' ? [home] : (home ?? [])).filter(Boolean);
  return !homes.some((h) => samePath(folder, h) || insideFolder(h, folder));
}

/** Whether a folder (split into parts) is where a disk is mounted: a whole other disk, not a folder on one. */
function mountRoot(parts: string[], windows: boolean): boolean {
  if (windows) return false;
  const [a, b] = parts;
  const n = parts.length;
  return (
    ((a === 'Volumes' || a === 'mnt' || a === 'media') && n === 2) ||
    (a === 'media' && n === 3) ||
    (a === 'run' && b === 'media' && n <= 4) ||
    (a === 'System' && b === 'Volumes' && n <= 3) ||
    (a === 'var' && b === 'home' && n === 2)
  );
}

/** The data volume every macOS path is also reachable under. */
const MAC_DATA = '/System/Volumes/Data';

/**
 * Every name the home folder goes by: as given, as resolved, under macOS's data volume (/System/Volumes/Data/Users/me)
 * and, on Fedora Silverblue and similar, both /home/me and /var/home/me. A grant is compared against all of them,
 * because resolving a path keeps whichever of these names it was written with.
 */
export function homeAliases(home: string | null, realHome: string | null = null): string[] {
  const out = new Set<string>();
  for (const h of [home, realHome]) {
    if (!h) continue;
    if (isWindowsPath(h)) {
      out.add(h);
      continue;
    }
    const t = h.replace(/\/+$/, '');
    const plain = t.startsWith(MAC_DATA + '/') ? t.slice(MAC_DATA.length) : t;
    out.add(plain);
    out.add(MAC_DATA + plain);
    if (plain.startsWith('/home/')) out.add('/var' + plain);
    if (plain.startsWith('/var/home/')) out.add(plain.slice(4));
  }
  return [...out];
}

/**
 * Every tool that reads files by path, and the arguments holding the paths it reads. A read anywhere but the working
 * folder, a folder allowed for this chat or the chat's own temporary folder asks the person, whichever approval mode is
 * on. Writes (exports, saves) are not reads and are not listed.
 */
export const READ_ARGS: Record<string, readonly string[]> = {
  ...Object.fromEntries(Object.entries(FOLDER_CALLS).map(([name, spec]) => [name, spec.reads])),
  ps_develop_raw: ['file_path'],
  ps_replace_sky: ['sky_file'],
  ps_add_adjustment_layer: ['cl_lut_name'],
  ps_apply_adjustment: ['cl_lut_name'],
  // The verb surface (open_photo and place_image come from FOLDER_CALLS).
  develop: ['file_path'],
  replace_sky: ['sky_file'],
  add_adjustment: ['cl_lut_name'],
  add_effect: ['map_path'],
  // The photos a batch reads (a list, or every photo in a folder); it writes into output_folder, and its action file to atn_path.
  batch: ['input_files', 'source_folder'],
};

/**
 * Argument names read as files in EVERY tool, listed in READ_ARGS or not, unless NOT_READ_ARGS says otherwise for that
 * tool. This fails closed: a tool the app does not know that takes one of these asks before reading outside the
 * working folder. Writes (output_path, out) are not here.
 */
export const READ_BY_NAME = [
  'file_path',
  'path',
  'source',
  'sources',
  'files',
  'slots',
  'map_path',
  'sky_file',
  'preset',
  'cl_lut_name',
  'lut',
  'file',
  'audio',
];

/** Per tool, the READ_BY_NAME arguments that are not reads: a file it writes, or not a file at all. A test checks the engine's tools against this. */
export const NOT_READ_ARGS: Record<string, readonly string[]> = {
  gimp_save_xcf: ['file_path'], // writes
  gimp_export: ['file_path'], // writes
  ps_apply_brush_stroke: ['path'], // the stroke's points
  ps_vector_mask: ['source'], // what the mask is made from
  gimp_select: ['source'], // a saved selection's name
  gimp_layer_mask: ['source'], // what the mask is made from
  gimp_retouch: ['source'], // a point in the image
  export_photo: ['file_path'], // writes
  layer_mask: ['source'], // what the mask is made from: the selection, white or black
  add_adjustment: ['preset'], // a curves preset's name from a fixed list
  path: ['path'], // the path's own name
  apply_image: ['source'], // the layer to read, by name
};

/** Arguments that take either a preset's own name (no folder in it, not a file the chat chose) or a file's path. */
const NAME_OR_PATH = new Set(['cl_lut_name', 'lut', 'preset']);

/**
 * A verb call's arguments with `editor_options` folded in. That field carries extra arguments for the editor's own tool
 * behind the verb, so a path can ride in it (a LUT, a displacement map, an output file): the path checks read it as if
 * it were a top-level argument. A top-level argument wins over one of the same name inside.
 */
export function effectiveArgs(args: Record<string, unknown>): Record<string, unknown> {
  const { editor_options: extra, ...rest } = args;
  return extra && typeof extra === 'object' && !Array.isArray(extra)
    ? { ...(extra as Record<string, unknown>), ...rest }
    : rest;
}

/**
 * Whether a call turns a switch on, at the top or inside `editor_options`. The engine takes "true" for true, and an
 * option can count when the field at the top is empty, so each place is looked at by itself and anything but a plain no
 * is a yes.
 */
export function saysYes(args: Record<string, unknown>, name: string): boolean {
  const extra = args.editor_options;
  const inside =
    extra && typeof extra === 'object' ? (extra as Record<string, unknown>)[name] : undefined;
  return [args[name], inside].some(
    (v) => v !== undefined && v !== null && v !== false && v !== 'false'
  );
}

/** The develop ops that never write a settings file. A test checks the engine's ops against this. */
export const DEVELOP_NO_SIDECAR = new Set(['read_file', 'read_layer', 'adjust_layer', 'list_presets']);
/** The raw developers that never write one: only Camera Raw keeps its settings there. */
const OTHER_DEVELOPERS = new Set(['darktable', 'rawtherapee', 'libraw']);
/** What develop op=open_raw takes that is not a setting: without one, it leaves a settings file that is there alone. */
const OPEN_RAW_PLAIN = new Set(['op', 'file_path', 'developer', 'use_sidecar', 'bit_depth', 'editor', 'document']);

/**
 * What a call does to the settings file (.xmp) beside the raw photo it names: `changes` one that is there, or only
 * `makes` one where there is none. Null for every other call. The engine works out a develop op that is left out, so a
 * call without one, or with one this list does not know, counts as a change. `op`, `mode` and `developer` are read at
 * the top only: the engine takes none of them from `editor_options`.
 */
export function sidecarUse(
  name: string,
  args: Record<string, unknown>
): { photo: string; use: 'changes' | 'makes' } | null {
  const { op, mode, developer } = args;
  args = effectiveArgs(args);
  const photo = args.file_path;
  if (typeof photo !== 'string' || !photo) return null;
  if (name === 'open_photo') return { photo, use: 'makes' };
  if (name === 'ps_develop_raw')
    return mode === 'read' || mode === 'list_presets' ? null : { photo, use: 'changes' };
  if (name !== 'develop') return null;
  if (typeof op === 'string' && DEVELOP_NO_SIDECAR.has(op)) return null;
  if (op !== 'open_raw') return { photo, use: 'changes' };
  if (typeof developer === 'string' && OTHER_DEVELOPERS.has(developer)) return null;
  const set = Object.keys(args).some((k) => !OPEN_RAW_PLAIN.has(k) && args[k] !== undefined && args[k] !== null);
  return { photo, use: set ? 'changes' : 'makes' };
}

/** The names the settings file of a raw photo can have: the photo's own, with the extension replaced. */
export function sidecarPaths(photo: string): string[] {
  const name = baseName(photo);
  const dot = name.lastIndexOf('.');
  const stem = photo.slice(0, photo.length - name.length) + (dot > 0 ? name.slice(0, dot) : name);
  return [`${stem}.xmp`, `${stem}.XMP`];
}

/** The arguments a call reads files through: its READ_ARGS, and every READ_BY_NAME argument it carries, less its NOT_READ_ARGS. */
function readArgNames(name: string, args: Record<string, unknown>): string[] {
  args = effectiveArgs(args);
  const skip = NOT_READ_ARGS[name] ?? [];
  const names = new Set([...(READ_ARGS[name] ?? []), ...READ_BY_NAME.filter((n) => n in args)]);
  return [...names].filter((n) => !skip.includes(n));
}

/**
 * The paths a call reads: [] when the tool reads none or none was given, null when a read argument is not a path or a
 * list or map of paths (so it cannot be checked, and asks).
 */
export function readPaths(name: string, args: Record<string, unknown>): string[] | null {
  args = effectiveArgs(args);
  const names = readArgNames(name, args);
  if (!names.length) return [];
  const out: string[] = [];
  return names.every((n) =>
    NAME_OR_PATH.has(n) && typeof args[n] === 'string' && !/[\\/]/.test(args[n] as string)
      ? true
      : collectPaths(args[n], out)
  )
    ? out
    : null;
}

/**
 * Argument names a file is SAVED to, in every tool (a folder a batch writes into counts: its files land inside it). A
 * test fails on any save-like argument of an engine or Pro tool that is not here or in WRITE_ARGS.
 */
export const WRITE_BY_NAME = ['output_path', 'out', 'output_folder', 'destination_folder'];
/** Per tool, other arguments it saves a file to. */
export const WRITE_ARGS: Record<string, readonly string[]> = {
  gimp_save_xcf: ['file_path'],
  gimp_export: ['file_path'],
  export_photo: ['file_path'],
  batch: ['atn_path'],
};

/**
 * The paths a call saves to: [] when it names none, null when a save argument is not a plain path (so it cannot be
 * checked, and asks).
 */
export function writePaths(name: string, args: Record<string, unknown>): string[] | null {
  args = effectiveArgs(args);
  const out: string[] = [];
  for (const n of new Set([...WRITE_BY_NAME, ...(WRITE_ARGS[name] ?? [])])) {
    const v = args[n];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') return null;
    out.push(v);
  }
  return out;
}

/**
 * Whether a call exports to a plain file name ("portrait.jpg") and names no place: no folder, no drive, no "~" and no
 * ".." anywhere in the call, and not a hidden file.
 */
export function savedByName(name: string, args: Record<string, unknown>): boolean {
  const { file_path: file, editor_options: extra, ...rest } = args;
  return (
    name === 'export_photo' &&
    typeof file === 'string' &&
    // eslint-disable-next-line no-control-regex
    /^[^\s.~][^\\/:\u0000-\u001f]*$/.test(file) &&
    (extra === undefined || extra === null) &&
    writePaths(name, rest)?.length === 0
  );
}

/** The last part of a path; '' when it ends in a separator. */
export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** The folder a path is in, as written (no trailing separator); null at a drive or the root. */
export function parentFolder(path: string): string | null {
  const t = path.replace(/[\\/]+$/, '');
  const i = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
  if (i <= 0) return null;
  const dir = t.slice(0, i);
  return /^[A-Za-z]:$/.test(dir) ? null : dir;
}

/**
 * The folder "Allow this folder for this chat" would allow for a call: a listing's own folder, or the one folder every
 * file the call reads or saves is in. Null when there is none or it may not be allowed (grantableFolder).
 */
export function folderToGrant(
  name: string,
  args: Record<string, unknown>,
  home: string | readonly string[] | null
): string | null {
  // That question is about one file, never about reading the folder it is in.
  if (name === ADD_PHOTO_TOOL) return null;
  let folder: string | null = null;
  if (name === LIST_FOLDER_TOOL) folder = typeof args.path === 'string' ? args.path : null;
  else {
    const paths = [...(readPaths(name, args) ?? []), ...(writePaths(name, args) ?? [])];
    const parents = [...new Set(paths.map(parentFolder))];
    folder = paths.length && parents.length === 1 ? parents[0] : null;
  }
  return folder && grantableFolder(folder, home) ? folder : null;
}

/** Tools that change every pixel of the photo: asked about on every call, never "allow for this chat". */
export const ASK_EVERY_TIME = new Set([
  'ps_transform_canvas',
  'gimp_transform_canvas',
  'transform_image',
]);

/** The path-like arguments a tool's input schema declares. */
export function pathArgNames(
  tool: Partial<Pick<ToolInfo, 'name' | 'inputSchema'>> | undefined
): string[] {
  const props = tool?.inputSchema?.properties;
  if (!props || typeof props !== 'object') return [];
  // A verb's `source` (a saved selection, what a mask is made from) or `path` (a brush stroke's points) names no file:
  // it is listed as not a read, and not a write, so it does not make every call ask. The per-editor tools keep asking.
  return SCHEMA_PATH_ARGS.filter((n) => n in props && !namesNoFile(tool?.name, n));
}

/** Whether a verb's argument is listed as neither a read nor a write: a name, a point or a choice, and no file. */
function namesNoFile(tool: string | undefined, arg: string): boolean {
  if (!tool || /^(ps|gimp|pc)_/.test(tool)) return false;
  return (NOT_READ_ARGS[tool] ?? []).includes(arg) && !(WRITE_ARGS[tool] ?? []).includes(arg);
}

/**
 * The path-like values of a call, as plain text lines for an approval card. With the tool's name, without the arguments
 * that name no file; one of the same name inside `editor_options` is the editor's own tool's, and stays.
 */
export function pathArgLines(args: Record<string, unknown>, tool?: string): string[] {
  const extra = args.editor_options;
  const inExtra = (n: string) => !!extra && typeof extra === 'object' && n in extra;
  const skip = (n: string) => namesNoFile(tool, n) && !inExtra(n);
  args = effectiveArgs(args);
  const one = (x: unknown): string =>
    typeof x === 'string'
      ? x
      : x && typeof x === 'object' && typeof (x as { file?: unknown }).file === 'string'
        ? (x as { file: string }).file
        : JSON.stringify(x);
  return PATH_ARGS.filter((n) => !skip(n) && args[n] !== undefined && args[n] !== null && args[n] !== '').map(
    (n) => {
      const v = args[n];
      return `${n}: ${Array.isArray(v) ? v.map(one).join(', ') : typeof v === 'string' ? v : JSON.stringify(v)}`;
    }
  );
}

/**
 * What the ops of a tool that no single annotation fits ask for, null for none. Drawing a font changes no photo and no
 * file; a saved one is installed on the computer. An op that is not here goes by the tool's own annotations.
 */
const OP_NEEDS: Readonly<Record<string, Readonly<Record<string, ApprovalNeed | null>>>> = {
  make_font: {
    guide: null,
    list: null,
    draw: null,
    change: null,
    save: { destructive: false, everyTime: false },
  },
};

/** The need of a call that names one of those ops and carries nothing that is a file or an option of an editor's own tool. */
function opNeed(
  name: string | undefined,
  args: Record<string, unknown> | undefined
): ApprovalNeed | null | undefined {
  const ops = name !== undefined && Object.hasOwn(OP_NEEDS, name) ? OP_NEEDS[name] : undefined;
  const op = args?.op;
  if (!ops || typeof op !== 'string' || !Object.hasOwn(ops, op)) return undefined;
  return args!.editor_options === undefined && pathArgLines(args!, name).length === 0 ? ops[op] : undefined;
}

/**
 * null when the tool is annotated read-only and reaches nowhere else; otherwise the user must approve each call.
 * With the call's arguments, a call that carries a file or folder is asked about every time, whatever the tool: a tool that
 * only sometimes takes a path (a LUT, a map, a sky image) stays allowable for the chat until a call actually has one.
 * A tool that is open-world or takes a path is asked about every time, read-only or not: what the model read
 * could steer it to a file, and the result can go to a hosted model.
 */
export function approvalNeed(
  tool: Partial<Pick<ToolInfo, 'name' | 'annotations' | 'inputSchema'>> | undefined,
  args?: Record<string, unknown>
): ApprovalNeed | null {
  const own = opNeed(tool?.name, args);
  if (own !== undefined) return own;
  const a = tool?.annotations;
  const destructive = a?.destructiveHint === true;
  // `editor_options` hands the editor's own tool arguments this app has not checked: a call with any asks every time.
  const options = args?.editor_options;
  const hasOptions = !!options && typeof options === 'object' && Object.keys(options).length > 0;
  const reaches =
    a?.openWorldHint === true ||
    pathArgNames(tool).length > 0 ||
    (!!args && pathArgLines(args, tool?.name).length > 0) ||
    hasOptions ||
    (!!tool?.name && ASK_EVERY_TIME.has(tool.name));
  if (a?.readOnlyHint === true && !destructive && !reaches) return null;
  return { destructive, everyTime: destructive || reaches };
}

/** The first paragraph, cut to `max` characters at a word boundary. */
export function compactDescription(text: string, max: number): string {
  const first = text
    .trim()
    .split(/\n\s*\n/)[0]
    .replace(/\s+/g, ' ');
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trimEnd() + '...';
}

/**
 * A copy of a JSON Schema with every nested `description` cut to `max` characters. The schema's shape (types, enums,
 * required, bounds) is untouched, so calls stay valid; only the prose shrinks.
 */
export function compactSchema<T>(schema: T, max: number): T {
  if (Array.isArray(schema)) return schema.map((s) => compactSchema(s, max)) as T;
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    out[k] =
      k === 'description' && typeof v === 'string'
        ? compactDescription(v, max)
        : compactSchema(v, max);
  }
  return out as T;
}

/**
 * What a local model is shown of a few large tools: the common part only. The call still goes to the full tool, and
 * every field and value shown here is one the full tool takes, so a call made from the light view is always valid.
 */
interface LightView {
  /** Fields left out of the schema (exact names, or a prefix ending in `_`). */
  drop?: string[];
  /** When set, only these fields are shown, whatever else the tool takes (so a new field never leaks into the light view). */
  only?: string[];
  /** Enum values kept, by field; the rest are left out. */
  keep?: Record<string, string[]>;
  /** One sentence added to the shortened description: what a call needs that the cut text may no longer say. */
  note?: string;
}

export const LOCAL_LIGHT_VIEWS: Record<string, LightView> = {
  // The everyday adjustments; channel mixer, selective color, gradient map, LUTs, posterize, threshold, grain and
  // black-and-white mixing stay with hosted models and the full tool list.
  ps_add_adjustment_layer: {
    keep: {
      type: [
        'curves',
        'levels',
        'hue_saturation',
        'brightness_contrast',
        'color_balance',
        'photo_filter',
        'vibrance',
        'exposure',
        'clarity_dehaze',
      ],
    },
    drop: ['bw_', 'cm_', 'sc_', 'gm_', 'cl_', 'pos_', 'thr_', 'grain_', 'into_active_group'],
  },
  // The everyday filters (blur, sharpen, noise, high pass) and only the fields they take; the distort, stylize and
  // render families, lens blur and the filter-mask operations stay with the full tool list.
  ps_filter: {
    note: 'Sharpen and smart_sharpen need amount and radius, and every filter runs on a pixel layer: select one with ps_select_layer first.',
    keep: {
      op: ['apply', 'list', 'remove'],
      type: [
        'gaussian_blur',
        'sharpen',
        'smart_sharpen',
        'noise',
        'reduce_noise',
        'high_pass',
        'denoise',
      ],
    },
    only: [
      'op',
      'type',
      'radius',
      'amount',
      'threshold',
      'noise_amount',
      'strength',
      'preserve_details',
      'color_noise',
      'sharpen_details',
      'apply_to_active_layer',
      'as_smart_filter',
      'index',
    ],
  },
  // Without marks the whole page can arrive as one flat layer, and the cut description loses the sentence that says so.
  make_graphic: {
    note: 'Mark each text block, box and photo with data-layer="Name" so each becomes its own layer; a photo goes in through photos (an open document id) or, in Photoshop and PhotoCraft, slots (a file path), as src="photo:<slot>". Say "editor" when more than one is installed.',
  },
  // The cut description loses the step that makes a scene work at all.
  make_video: {
    note: 'Call op=guide first: it gives the page contract (html plus a script that sets window.seek(t)) and the motion kit. Preview before you render.',
  },
  make_sound: {
    note: 'Call op=guide first: it gives the track contract (a Tone.js script), the kit and style recipes. Preview before you render.',
  },
  // The cut description loses the question that has to come first.
  make_font: {
    note: 'Call op=guide first: it gives the starting styles and settings. With a photo (document), ask the person whose lettering it is before op=draw, and pass their answer as whose.',
  },
  // Image and layer ids are both small numbers, and a compose build reports a new image's id.
  gimp_add_adjustment: {
    note: '`image` is the image id and `layer_id` a layer inside it (gimp_inspect lists the layers); they are different numbers.',
  },
  // The whole schema stays; the cut description just loses the rule a call most often misses.
  ps_select: {
    note: 'Rectangle and ellipse need all four of left, top, right and bottom (pixels); none clears the selection.',
  },
  // Drawing annotations on a preview is rarely needed in a chat and is the bulk of the schema.
  ps_get_preview: { drop: ['annotations'] },
  // The chat reads the user's mindsets; building one happens on the Director's page.
  ps_my_mindset: {
    keep: { op: ['list', 'show'] },
    only: ['op', 'name'],
  },
};

const dropped = (field: string, drop: string[]) =>
  drop.some((d) => (d.endsWith('_') ? field.startsWith(d) : field === d));

export function lightSchema(
  schema: Record<string, unknown>,
  view: LightView
): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(props)) {
    if (view.only && !view.only.includes(k)) continue;
    if (dropped(k, view.drop ?? [])) continue;
    const keep = view.keep?.[k];
    out[k] =
      keep && Array.isArray(v.enum)
        ? { ...v, enum: (v.enum as unknown[]).filter((e) => keep.includes(String(e))) }
        : v;
  }
  const required = Array.isArray(schema.required)
    ? (schema.required as string[]).filter((r) => r in out)
    : undefined;
  return { ...schema, properties: out, ...(required ? { required } : {}) };
}

/**
 * `maxFieldDescription`, when given (local models), shortens the descriptions inside each tool's input schema and
 * shows the light view of the largest tools. Full schemas for a few families would fill most of a 16K context.
 */
/** Local models get shorter tool descriptions (their context is small); hosted ones get the full text. */
export const LOCAL_DESCRIPTION_CHARS = 360;
export const HOSTED_DESCRIPTION_CHARS = 1200;
/** Each field description inside a light-view tool schema (the full view keeps them whole). */
export const LOCAL_FIELD_CHARS = 80;

export type ToolView = 'full' | 'light';

/** Local models always get the light view; Editmamei AI gets it while its setting is on; every other provider the full one. */
export function toolView(
  kind: 'local' | 'saved' | 'hosted',
  editmameiAi: boolean,
  lightSetting: boolean
): ToolView {
  if (kind === 'local') return 'light';
  return kind === 'saved' && editmameiAi && lightSetting ? 'light' : 'full';
}

export const toolSpecsForView = (tools: ToolInfo[], view: ToolView): ToolSpec[] =>
  view === 'light'
    ? toToolSpecs(tools, LOCAL_DESCRIPTION_CHARS, LOCAL_FIELD_CHARS)
    : toToolSpecs(tools, HOSTED_DESCRIPTION_CHARS);

export function toToolSpecs(
  tools: ToolInfo[],
  maxDescription: number,
  maxFieldDescription?: number
): ToolSpec[] {
  return tools.map((t) => {
    if (!maxFieldDescription)
      return {
        name: t.name,
        description: compactDescription(t.description, maxDescription),
        inputSchema: t.inputSchema,
      };
    const view = LOCAL_LIGHT_VIEWS[t.name];
    const schema = view ? lightSchema(t.inputSchema, view) : t.inputSchema;
    const description = compactDescription(t.description, maxDescription);
    return {
      name: t.name,
      description: view?.note ? `${description} ${view.note}` : description,
      inputSchema: compactSchema(schema, maxFieldDescription),
    };
  });
}

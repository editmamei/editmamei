/**
 * An engine that serves calls from another device (Editmamei Desktop's Remote control) refuses, by itself, what such
 * a call may never do. Whoever started it has checked each call already; this is a second list, kept here on purpose, so
 * one mistake in the first does not open the rest of the engine.
 *
 * On when `EDITMAMEI_REMOTE_CONTROL` is set, to the things the person allows: `preview`, `edit`, `save`, or `look` for
 * none of them. An unknown word allows nothing. It is read once, at start, and no call can change it.
 */
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, relative, sep } from 'node:path';
import type { ToolResult } from './tool-registry.js';
import { localPathProblem } from '../utils/local-path.js';
import { rawExtension } from '../raw/libraw.js';
import { photoshopId, remoteDocumentsFromEnv, type RemoteDocuments } from './remote-documents.js';

export type RemoteNeed = 'look' | 'preview' | 'edit' | 'save';

interface RemoteRule {
  need: RemoteNeed;
  /** A second thing the person has to allow. */
  also?: RemoteNeed;
  /** Ops that only read, so they need nothing switched on. */
  look?: readonly string[];
  /** Ops that need a second thing allowed. */
  ops?: Readonly<Record<string, RemoteNeed>>;
  /** Ops that never run here. */
  never?: readonly string[];
  /** What its `file_path` or `path` names. A verb without one takes neither field. */
  path?: 'read' | 'folder' | 'write';
  /** Its `path` is a drawn path's own name in the document, and no file. */
  pathIsName?: true;
  /** It takes a raw camera file too. */
  raw?: true;
  /** Its `photos` names open documents, one for each place in a layout. A verb without this takes no such field. */
  photos?: true;
  /** Its `from_document` names another open document. A verb without this takes no such field. */
  from?: true;
  /** Its `documents` lists open documents. A verb without this takes no such field. */
  documents?: true;
  /** The ops that read a list of files, the field that lists them, and the field that names the folder for what is made. */
  files?: { ops: readonly string[]; from: string; to: string };
  /** Fields that need more allowed than the verb itself. */
  fields?: Readonly<Record<string, RemoteNeed>>;
  /** Its answer names the folder of the app's own files, which is cut down whatever the editor. */
  ownFolder?: true;
}

/**
 * Every verb a remote call may use. One that is not here is refused, a new one too until someone adds it. run_steps stays
 * out: a step inside it does not come through here, so whoever started this engine sends each step as a call of its own.
 */
export const REMOTE_VERBS: Readonly<Record<string, RemoteRule>> = {
  status: { need: 'look' },
  tool_guide: { need: 'look' },
  // With no path it is about every shared folder. A sheet shows pictures.
  list_folder: { need: 'look', path: 'folder', fields: { sheet: 'preview' } },
  open_photo: { need: 'look', path: 'read', raw: true },
  close_photo: { need: 'look' },
  inspect: { need: 'look' },
  get_histogram: { need: 'look' },
  find_objects: { need: 'look' },
  preview: { need: 'preview' },
  selection_preview: { need: 'preview' },
  compare: { need: 'preview' },
  select: { need: 'edit' },
  add_adjustment: { need: 'edit' },
  layer: { need: 'edit' },
  layer_mask: { need: 'edit' },
  history: { need: 'edit' },
  retouch: { need: 'edit', never: ['generative_remove'] },
  text: { need: 'edit' },
  shape: { need: 'edit' },
  layer_style: { need: 'edit', look: ['list'] },
  smart_object: { need: 'edit' },
  transform_layer: { need: 'edit' },
  place_image: { need: 'edit', path: 'read', from: true },
  modify_selection: { need: 'edit' },
  saved_selection: { need: 'edit', look: ['list'], never: ['import'] },
  new_canvas: { need: 'edit' },
  crop: { need: 'edit' },
  resize: { need: 'edit' },
  canvas_size: { need: 'edit' },
  transform_image: { need: 'edit' },
  convert_mode: { need: 'edit' },
  add_effect: { need: 'edit' },
  manage_filters: { need: 'edit', look: ['list'] },
  bake: { need: 'edit' },
  fill: { need: 'edit' },
  match_layer: { need: 'edit' },
  paint: { need: 'edit' },
  path: { need: 'edit', look: ['list'], pathIsName: true },
  guides: { need: 'edit' },
  apply_image: { need: 'edit' },
  warp_layer: { need: 'edit' },
  replace_sky: { need: 'edit', look: ['list_skies'] },
  read_scene: { need: 'preview' },
  // The look of an open photo. The ops on a raw file write beside the original, or list what else is on the computer.
  develop: {
    need: 'edit',
    look: ['read_layer'],
    never: ['read_file', 'adjust_file', 'open_raw', 'list_presets'],
  },
  // It writes nothing in the photo, but it measures it by hiding layers for a moment.
  plan_edit: { need: 'edit', look: ['find'], documents: true },
  my_mindset: { need: 'look', never: ['questions', 'build', 'save', 'delete'], ownFolder: true },
  batch: {
    need: 'edit',
    also: 'save',
    never: ['export_action'],
    raw: true,
    files: { ops: ['preview', 'run'], from: 'input_files', to: 'output_folder' },
  },
  edit_set: {
    need: 'edit',
    also: 'save',
    look: ['review', 'status'],
    raw: true,
    files: { ops: ['start'], from: 'sources', to: 'out' },
  },
  make_graphic: { need: 'edit', photos: true },
  // Saving a font installs it for the person. Lettering in an open photo is read, and nothing in the photo changes.
  make_font: {
    need: 'edit',
    look: ['guide', 'list'],
    ops: { save: 'save' },
    never: ['delete'],
    fields: { document: 'preview' },
    ownFolder: true,
  },
  export_photo: { need: 'save', path: 'write' },
};

/** Fields that reach past a verb: another editor, its own tools, a file of settings, or a file that is already there. */
export const REMOTE_NEVER_FIELDS: readonly string[] = [
  'editor',
  'editor_options',
  'confirm_adobe_credits',
  'overwrite',
  'save',
  'lut',
  'raw_setup',
  'suppress_dialogs',
  // Image files by their paths, for a layout.
  'slots',
  'sky_file',
  // A folder in place of a list of files, how raw files are developed, and an action file.
  'source_folder',
  'destination_folder',
  'raw',
  'atn_path',
];

/** Verbs that work on no open document. */
const NO_DOCUMENT = new Set([
  'status',
  'tool_guide',
  'list_folder',
  'open_photo',
  'new_canvas',
  'make_graphic',
  'my_mindset',
  'batch',
  'edit_set',
]);

/** The tool that lays a page out as layers, in a document of its own. */
export const LAYOUT_TOOL = 'make_graphic';

/** Said when the engine has no layout tool: a design can still be made step by step. */
export const NO_LAYOUTS =
  'This computer cannot lay out a whole design at once. Make it in steps: new_canvas, then text, shape and fill.';

/**
 * What a plan of a new design may say. Any other field, which could be another name for `document`, makes it a call that
 * has to name its photo.
 */
export const NEW_DESIGN_FIELDS: ReadonlySet<string> = new Set([
  'op',
  'job',
  'checklist',
  'mindset',
  'my_mindset',
  'style',
  'deliverable',
  'subject',
  'story',
  'restart',
  'go_ahead',
  'request',
  'sees',
  'count',
]);

/** Whether a call plans a design and gives no `document`, whatever else it says. */
export const namesNoDesign = (verb: string, args: Record<string, unknown>): boolean =>
  verb === 'plan_edit' &&
  args.op === 'plan' &&
  args.job === 'design' &&
  args.document === undefined;

/** Whether a call plans a design that does not exist yet, so it is about no document. */
const plansNewDesign = (verb: string, args: Record<string, unknown>): boolean =>
  namesNoDesign(verb, args) && Object.keys(args).every((field) => NEW_DESIGN_FIELDS.has(field));

/**
 * Whether the tool behind plan_edit reads no document for a new design. One from before there were designs plans the
 * active document instead, which may be the person's own. With no such tool nothing is read at all.
 */
export function knowsNewDesigns(
  tool: { inputSchema: { properties?: unknown } } | undefined
): boolean {
  if (!tool) return true;
  const properties = tool.inputSchema.properties as Record<string, { enum?: unknown }> | undefined;
  const jobs = properties?.job?.enum;
  return Array.isArray(jobs) && jobs.includes('design');
}

/** The tool that plans in the person's own Photoshop. */
export const PLAN_TOOL = 'ps_plan_edit';

/** Said when that tool is from before there were designs. */
export const NO_NEW_DESIGNS =
  'Editmamei Pro on this computer is too old to plan a new design. Go on without a plan, or update it there and start Editmamei again.';

const SAVED = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.psd']);
const OPENED = new Set([...SAVED, '.heic', '.heif', '.hif']);

/**
 * Where a full path begins: a drive, a network place, or a folder of a Mac. In a text that holds JSON, each backslash is
 * there twice, and a new line is a letter. An apostrophe after a letter is part of a name.
 */
const PATH_START =
  /(?:\b|(?<=\\[nrt]))[A-Za-z]:[\\/]|(?<=^|[\s"(=,]|(?<!\w)')(?:\\{2,8}(?=\w)|~\/|(?:\/[A-Za-z])?\/(?:Users|Volumes|home|private|var|tmp)\/)/g;

/** Finds a folder at the start of a text, however its slashes are written, and not one that only begins like it. */
const atStart = (folder: string): RegExp => {
  const names = folder.replace(/[\\/]+$/, '').split(/[\\/]+/);
  const name = (n: string) => n.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  return new RegExp(
    `^${names.map(name).join('[\\\\/]+')}(?=[\\\\/]|$|[^\\p{L}\\p{N}_][^\\\\/]*$)`,
    'iu'
  );
};

/**
 * `text` with each full path cut down to its last name, but for those in the folders that `shared` finds. A name may hold
 * most of what a sentence does, so of several paths on a line only the last name may be left.
 */
function withoutFolders(text: string, shared: readonly RegExp[]): string {
  let out = '';
  let at = 0;
  for (const start of text.matchAll(PATH_START)) {
    if (start.index < at) continue;
    const from = start.index + start[0].length;
    const path = start[0] + /^[^"<>|:*?\r\n]*/.exec(text.slice(from))![0];
    const root = shared.map((r) => r.exec(path)?.[0]).find((r) => r !== undefined);
    // The last slash may be the one that escapes a quote.
    const name = path.replace(/[\\/]+$/, '').search(/[^\\/]*$/);
    out += text.slice(at, start.index) + (root ?? '');
    at = start.index + (root?.length ?? name);
  }
  return out + text.slice(at);
}

const SWITCHED_OFF: Record<Exclude<RemoteNeed, 'look'>, string> = {
  preview: 'Previews are switched off for Remote control on this computer.',
  edit: 'Edits are switched off for Remote control on this computer.',
  save: 'Saving is switched off for Remote control on this computer.',
};

/** The place itself, links followed, or undefined when it is not a local place that exists. */
function real(path: string): string | undefined {
  if (localPathProblem(path)) return undefined;
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

export function within(path: string, folder: string): boolean {
  const r = relative(folder, path);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

export class RemoteGuard {
  private readonly allowed: ReadonlySet<string>;

  constructor(
    allowed: string,
    private readonly readRoots: readonly string[],
    private readonly writeRoot: string | undefined,
    /** Set when the editor is the person's own Photoshop. */
    private readonly documents?: RemoteDocuments
  ) {
    this.allowed = new Set(allowed.split(',').map((w) => w.trim().toLowerCase()));
  }

  get previews(): boolean {
    return this.allowed.has('preview');
  }

  offers(verb: string): boolean {
    return Object.hasOwn(REMOTE_VERBS, verb);
  }

  /** Whether a call of this verb, or of this op of it, may run: a plan names only steps that can be done. */
  runs(verb: string, op?: string): boolean {
    if (!this.offers(verb)) return false;
    const rule = REMOTE_VERBS[verb];
    if (op !== undefined && rule.never?.includes(op)) return false;
    return this.missing(rule, op) === undefined;
  }

  /** What the person has not allowed, of what this needs. */
  private missing(
    rule: RemoteRule,
    op: string | undefined
  ): Exclude<RemoteNeed, 'look'> | undefined {
    if (op !== undefined && rule.look?.includes(op)) return undefined;
    const own = op !== undefined && Object.hasOwn(rule.ops ?? {}, op) ? rule.ops![op] : undefined;
    return [rule.need, rule.also, own].find(
      (n): n is Exclude<RemoteNeed, 'look'> =>
        n !== undefined && n !== 'look' && !this.allowed.has(n)
    );
  }

  private fieldMissing(
    rule: RemoteRule,
    args: Record<string, unknown>
  ): Exclude<RemoteNeed, 'look'> | undefined {
    return Object.entries(rule.fields ?? {})
      .filter(([field]) => (args[field] ?? false) !== false)
      .map(([, need]) => this.missing({ need }, undefined))
      .find((need) => need !== undefined);
  }

  /** Why this call is refused, or undefined when it may run. */
  problem(verb: string, args: Record<string, unknown>): string | undefined {
    if (!this.offers(verb)) return 'That cannot be done through Remote control.';
    const rule = REMOTE_VERBS[verb];
    const never = REMOTE_NEVER_FIELDS.find((f) => args[f] !== undefined);
    if (never) return `${verb} takes no ${never} through Remote control.`;
    // Help names an op of another verb, and only reads about it.
    const op = verb === 'tool_guide' ? undefined : (args.op ?? undefined);
    if (op !== undefined && typeof op !== 'string') return 'op must be text.';
    if (op !== undefined && rule.never?.includes(op))
      return `${verb} op=${op} cannot be done through Remote control.`;
    const missing = this.missing(rule, op) ?? this.fieldMissing(rule, args);
    if (missing) return SWITCHED_OFF[missing];
    return (
      this.documentProblem(verb, args) ??
      this.fromProblem(rule, args) ??
      this.photosProblem(rule, args) ??
      this.documentsProblem(rule, args) ??
      this.pathProblem(rule, args) ??
      this.filesProblem(rule, op, args)
    );
  }

  /**
   * In the person's own Photoshop a call names its document: left out, it would reach whichever one is active. One that
   * was open before is never closed from another device, and its checkpoints stay.
   */
  private documentProblem(verb: string, args: Record<string, unknown>): string | undefined {
    if (!this.documents || NO_DOCUMENT.has(verb)) return undefined;
    if (verb === 'inspect' && (args.what === 'documents' || args.what === 'fonts')) {
      if (args.document === undefined) return undefined;
    }
    // These name no photo, or several in a list of their own. A new design has none yet.
    if (verb === 'plan_edit' && args.document === undefined) {
      const several = Array.isArray(args.documents) && args.documents.length > 0;
      if (args.op === 'find' || several) return undefined;
      if (plansNewDesign(verb, args)) return undefined;
    }
    if (verb === 'replace_sky' && args.op === 'list_skies' && args.document === undefined)
      return undefined;
    // With no document it draws from words, and never takes the photo that is open.
    if (verb === 'make_font' && args.document === undefined) return undefined;
    if (args.document === undefined) return 'Open a photo first, or say which one with document.';
    const id = photoshopId(args.document);
    const unreachable = this.unreachable(args.document);
    if (id === undefined || unreachable) return unreachable;
    if (this.documents.isOurs(id)) return undefined;
    if (verb === 'close_photo')
      return 'That photo was open in Photoshop before. Only the person at the computer closes it.';
    if (verb === 'history' && args.op === 'delete')
      return 'The checkpoints of a photo that was open before stay.';
    // These two only look, but on the way they change the selection, or go a step back in the history.
    if (
      (verb === 'get_histogram' && (args.selected_only ?? false) !== false) ||
      (verb === 'selection_preview' && args.name !== undefined)
    )
      return `${verb} takes no ${verb === 'get_histogram' ? 'selected_only' : 'name'} on a photo that was open before.`;
    return undefined;
  }

  /** Why a call may not reach this document in the person's own Photoshop, not even to look at it. */
  private unreachable(document: unknown): string | undefined {
    if (!this.documents) return undefined;
    const id = photoshopId(document);
    if (id === undefined) return 'That is not a photo open in Photoshop.';
    return this.documents.isOurs(id) || this.documents.all
      ? undefined
      : 'That photo is not open for Remote control.';
  }

  /** The open photo that something is taken from is held to what a `document` is. */
  private fromProblem(rule: RemoteRule, args: Record<string, unknown>): string | undefined {
    if (args.from_document === undefined) return undefined;
    if (!rule.from) return 'This takes no from_document through Remote control.';
    return this.unreachable(args.from_document);
  }

  /** Each open document that a layout shows is held to what a `document` is. */
  private photosProblem(rule: RemoteRule, args: Record<string, unknown>): string | undefined {
    const { photos } = args;
    if (photos === undefined) return undefined;
    if (!rule.photos) return 'This takes no photos through Remote control.';
    if (typeof photos !== 'object' || photos === null || Array.isArray(photos))
      return 'photos takes a name and an open photo for each place in the layout.';
    for (const document of Object.values(photos)) {
      const why = this.unreachable(document);
      if (why) return why;
    }
    return undefined;
  }

  /** The same for each document in a list. */
  private documentsProblem(rule: RemoteRule, args: Record<string, unknown>): string | undefined {
    const { documents } = args;
    if (documents === undefined) return undefined;
    if (!rule.documents) return 'This takes no documents through Remote control.';
    if (!Array.isArray(documents)) return 'documents takes a list of open photos.';
    for (const document of documents) {
      const why = this.unreachable(document);
      if (why) return why;
    }
    return undefined;
  }

  /** Every file of a list is held to what one file is, and what is made goes in the output folder or in one inside it. */
  private filesProblem(
    rule: RemoteRule,
    op: string | undefined,
    args: Record<string, unknown>
  ): string | undefined {
    if (!rule.files) return undefined;
    const { ops, from, to } = rule.files;
    const reads = op !== undefined && ops.includes(op);
    if (!reads)
      return args[from] === undefined && args[to] === undefined
        ? undefined
        : `op=${op} takes no ${from} or ${to}.`;
    const files = args[from];
    if (!Array.isArray(files) || files.length === 0) return `${from} is needed: a list of photos.`;
    for (const file of files) {
      const why = this.photoProblem(file, rule.raw === true);
      if (why) return why;
    }
    return this.newFolderProblem(args[to], to);
  }

  private newFolderProblem(path: unknown, field: string): string | undefined {
    const root = this.writeRoot ? real(this.writeRoot) : undefined;
    const no = 'Remote control saves photos to its own output folder only.';
    if (typeof path !== 'string' || !path) return `${field} is needed.`;
    if (!root || localPathProblem(path)) return no;
    let found;
    try {
      found = lstatSync(path, { throwIfNoEntry: false });
    } catch {
      // Below a file, say, or not to be looked at: no place for a folder.
      return no;
    }
    // One that is there is the folder itself, or one straight in it, and no link to elsewhere.
    if (found) {
      const at = real(path);
      const there = at === root || (at !== undefined && dirname(at) === root);
      return there && real(dirname(path)) === dirname(at!) && basename(path) === basename(at!)
        ? undefined
        : no;
    }
    return real(dirname(path)) === root && !basename(path).includes(':') ? undefined : no;
  }

  /**
   * An answer without where the person keeps their files: a path outside the shared folders is cut down to the file's
   * name, in the fields and in the text.
   */
  withoutPaths(result: ToolResult): ToolResult {
    const roots = [...this.readRoots, ...(this.writeRoot ? [this.writeRoot] : [])];
    const shared = roots.flatMap((r) => [r, real(r) ?? r]).map(atStart);
    const cut = (text: string) => withoutFolders(text, shared);
    const each = (v: unknown): unknown => {
      if (typeof v === 'string') return cut(v);
      if (Array.isArray(v)) return v.map(each);
      if (v === null || typeof v !== 'object') return v;
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, each(x)]));
    };
    return {
      ...result,
      content: result.content.map((c) => (c.type === 'text' ? { ...c, text: cut(c.text) } : c)),
      ...(result.structuredContent
        ? { structuredContent: each(result.structuredContent) as Record<string, unknown> }
        : {}),
    };
  }

  private pathProblem(rule: RemoteRule, args: Record<string, unknown>): string | undefined {
    const field = rule.path === 'folder' ? 'path' : 'file_path';
    for (const f of ['path', 'file_path'])
      if (
        args[f] !== undefined &&
        !(rule.path && f === field) &&
        !(rule.pathIsName && f === 'path')
      )
        return `This takes no ${f} through Remote control.`;
    if (!rule.path) return undefined;
    const value = args[field];
    if (rule.path === 'folder' && value === undefined) return undefined;
    // The other place it can come from, already held to its own rule.
    if (rule.from && value === undefined && args.from_document !== undefined) return undefined;
    if (typeof value !== 'string' || !value) return `${field} is needed.`;
    if (rule.path === 'write') return this.newFileProblem(value);
    if (rule.path === 'read') return this.photoProblem(value, rule.raw === true);
    return this.sharedProblem(value);
  }

  private sharedProblem(value: string): string | undefined {
    const at = real(value);
    // One answer for "not there" and "not shared".
    const roots = [...this.readRoots, ...(this.writeRoot ? [this.writeRoot] : [])];
    if (
      !at ||
      !roots.some((r) => {
        const root = real(r);
        return root !== undefined && within(at, root);
      })
    )
      return 'That is not in a folder shared for Remote control.';
    return undefined;
  }

  private photoProblem(value: unknown, raw: boolean): string | undefined {
    if (typeof value !== 'string' || !value) return 'A photo is named by its full path.';
    const why = this.sharedProblem(value);
    if (why) return why;
    const at = real(value)!;
    return statSync(at).isFile() &&
      (OPENED.has(extname(at).toLowerCase()) || (raw && rawExtension(at) !== undefined))
      ? undefined
      : 'Only photos can be opened through Remote control.';
  }

  /** A save makes a new photo straight in the output folder, never over anything. */
  private newFileProblem(path: string): string | undefined {
    const root = this.writeRoot ? real(this.writeRoot) : undefined;
    const name = basename(path);
    if (
      !root ||
      localPathProblem(path) ||
      real(dirname(path)) !== root ||
      name.includes(':') ||
      !SAVED.has(extname(name).toLowerCase())
    )
      return 'Remote control saves photos to its own output folder only.';
    // Anything there counts, a broken link too: a save would go through it.
    return lstatSync(path, { throwIfNoEntry: false })
      ? 'There is already a file with that name.'
      : undefined;
  }
}

/**
 * The folders a call from another device may look in, for an engine that serves such calls. One that has become a link
 * since it was shared is left out: what it leads to was never shared.
 */
export function sharedFoldersFromEnv(
  env: Record<string, string | undefined> = process.env
): { folders: string[]; output: string | undefined } | undefined {
  if (!isRemote(env)) return undefined;
  const still = (path: string) => {
    const at = real(path);
    return at !== undefined && relative(path, at) === '';
  };
  const output = env.EDITMAMEI_PHOTOCRAFT_WRITE_ROOT?.trim();
  const own = output && still(output) ? output : undefined;
  return {
    folders: readRoots(env).filter((r) => still(r) && !(own && relative(own, r) === '')),
    output: own,
  };
}

const readRoots = (env: Record<string, string | undefined>): string[] =>
  (env.EDITMAMEI_PHOTOCRAFT_READ_ROOTS ?? '')
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean);

/** Whether this engine serves calls from another device. */
export const isRemote = (env: Record<string, string | undefined> = process.env): boolean =>
  env.EDITMAMEI_REMOTE_CONTROL !== undefined;

/** The guard this process runs under, or undefined for an engine that serves the person's own apps. */
export function remoteGuardFromEnv(
  env: Record<string, string | undefined> = process.env,
  documents: RemoteDocuments | undefined = remoteDocumentsFromEnv(env)
): RemoteGuard | undefined {
  const allowed = env.EDITMAMEI_REMOTE_CONTROL;
  if (allowed === undefined) return undefined;
  return new RemoteGuard(
    allowed,
    readRoots(env),
    env.EDITMAMEI_PHOTOCRAFT_WRITE_ROOT?.trim() || undefined,
    documents
  );
}

/** The refusal of a call the guard does not pass. Desktop looks for the code before it uses an engine. */
export function remoteRefusal(message: string): ToolResult {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
    structuredContent: { code: 'remote_refused', message },
  };
}

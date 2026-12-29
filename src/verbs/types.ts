/**
 * Engine 2: one verb surface over many editors.
 *
 * A verb is one tool the AI sees (`add_adjustment`, `layer_mask`), the same in every editor. Its
 * ops are the discriminator values (`type: curves`, `op: create`). Each editor adapter binds the
 * ops it can run to that editor's own machinery; the verb layer validates the call, works out
 * which document and editor it is for, checks the op's tier, runs the binding and wraps the
 * result in one envelope.
 *
 * Everything a verb needs is declared here once: its schema, its family, its ops and their
 * consistency class, and the old per-editor tool names it replaces. Tiers, groups, activity
 * classes, the list of tools and the legacy-name map are all generated from it.
 */
import type { ObjectSchema, ToolResult } from '../core/tool-registry.js';
import type { Tier } from '../core/tool-tiers.js';
import type { EditorDescription } from './editors.js';
import type { FamilyId } from './verb-names.js';

/** The editors built into the engine. */
export type BuiltinEditorId = 'photoshop' | 'gimp' | 'photocraft';

/** An editor's id: a built-in one, or one a host registers for its own engine instance. */
export type EditorId = BuiltinEditorId | (string & {});

/** The built-in editors, in the router's quality order. A host's own list replaces this per instance. */
export const EDITORS: readonly BuiltinEditorId[] = ['photoshop', 'gimp', 'photocraft'];

/** The prefix a built-in editor's document ids carry (`ps:1234`), and its legacy tool prefix. */
export const EDITOR_PREFIX: Record<BuiltinEditorId, string> = {
  photoshop: 'ps',
  gimp: 'gimp',
  photocraft: 'pc',
};

export const EDITOR_LABEL: Record<BuiltinEditorId, string> = {
  photoshop: 'Photoshop',
  gimp: 'GIMP',
  photocraft: 'PhotoCraft',
};

/** A document in one editor. `id` is that editor's own id, kept as a string. */
export interface DocRef {
  editor: EditorId;
  id: string;
}

/**
 * How closely an op's result must match across editors (plan section 8).
 * - exact: same pixels within rounding (curves, levels, invert).
 * - calibrated: same visible result after a per-editor calibration table (brightness, exposure).
 * - intent: the same kind of change, judged by eye (color temperature, clarity).
 * - mindset: whole-edit consistency of approach and intensity.
 */
export type ConsistencyClass = 'exact' | 'calibrated' | 'intent' | 'mindset' | 'n/a';

/** The verb families: how the surface is grouped for discovery (defined with the verb names). */
export type { FamilyId };

export interface FamilyInfo {
  id: FamilyId;
  title: string;
  purpose: string;
}

/** Other work in the same editor, for a binding that needs a second document or another verb. */
export interface BesideCalls {
  /** Run another verb, as this host binds it, on `doc` (made the active one) or on no document. */
  run(verb: string, op: string, args: Record<string, unknown>, doc?: DocRef): Promise<ToolResult>;
  /** The context for another document of this editor, which is made the active one. */
  at(doc: DocRef): Promise<BindContext>;
  /** Ids of the documents open now. */
  open(): Promise<string[]>;
  /** A document id a call gave, checked to be this editor's. */
  parse(id: unknown): DocRef;
}

/** What a binding gets besides the verb's own arguments. */
export interface BindContext {
  /** The target document, when the verb takes one and it was resolved. */
  doc?: DocRef;
  /** The call named no document, so `doc` is the one last used, or the editor's active one. */
  documentAssumed?: boolean;
  /**
   * The editor this call runs in. A binding names its documents and itself from this, not from
   * its own editor's constants, so an editor derived from another shows its own ids and label.
   */
  editor?: EditorDescription;
  /** Run any registered tool (the kernel's invokeTool broker). */
  invoke(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** Whether a tool is registered right now. */
  has(name: string): boolean;
  /** Run an ExtendScript body in Photoshop through the host wrapper (Photoshop adapter only). */
  executeScript?(body: string, timeoutMs?: number): Promise<unknown>;
  /**
   * Run a step after the binding finishes, whether it succeeded or failed (the engine provides
   * this around each binding). Steps run last-in first-out; a failing step is ignored.
   */
  defer?(step: () => Promise<void>): void;
  /** For `history op=undo`: only while exactly this many calls can be undone, else it refuses. */
  undoableIs?: number;
  /** The engine provides this around each binding. */
  beside?: BesideCalls;
}

/**
 * One op, run in one editor. `run` returns the editor's result; the verb layer adds the envelope.
 * Throw a `VerbError` to refuse with one of the shared codes.
 */
export interface Binding {
  /**
   * The legacy tool this binding mostly runs, used for the tier check and the catalog. For an op a
   * module provides (providers.ts), `provider:<module id>`: no tool of that name is registered.
   *
   * Left out for a DIRECT binding: one that runs the editor through its own typed functions
   * (src/editors/<editor>/), with no tool in between. Its tier is its OP_TIERS row
   * (src/core/op-tiers.ts), which fails closed to dev, and it takes no editor_options.
   */
  tool?: string;
  /** Supplied by a module's op provider: offered while that module is loaded, whatever `tool`. */
  provided?: boolean;
  /** Extra tools it needs, all of which must be registered for the op to be offered. */
  needs?: string[];
  /** Other tools it may run with the caller's editor_options (Photoshop export: ps_save_psd). */
  alsoTools?: string[];
  /** Fields of the op this editor has no control for: left out where no editor has one (limits.ts). */
  unsupportedFields?: string[];
  /** The same for single values of a field that has a list of them. */
  unsupportedValues?: Record<string, readonly unknown[]>;
  /** A save that writes the document at its own size, never a smaller copy. */
  fullSizeOnly?: true;
  /**
   * For a host's editor whose binding runs a built-in one: the editor whose limits hold for the op,
   * so a call is corrected and listed as it is there (correct/index.ts, rulesEditor).
   */
  rulesOf?: BuiltinEditorId;
  /**
   * How long the op may take, when that is longer than its tools' own budgets (a raw develop runs
   * a program before the editor opens the result). The verb's budget is the longest of its ops.
   */
  budgetMs?: number;
  run(args: Record<string, unknown>, ctx: BindContext): Promise<ToolResult>;
}

export interface OpSpec {
  /** The discriminator value, or 'default' for a verb with no discriminator. */
  name: string;
  consistency: ConsistencyClass;
  /**
   * One line: what this op does and the fields it takes, by name. It becomes this op's line in
   * the verb's description (define.ts), so it never carries an example: `example` does.
   */
  summary?: string;
  /** Said in the verb's description where this op is not offered: the other way to its result. */
  instead?: string;
  /**
   * The verb's fields this op takes besides the verb's `common` ones. When any op of a verb lists
   * its fields, a call that passes a field its op doesn't take is refused, naming the ops that do.
   */
  fields?: readonly string[];
  /** Fields this op can't run without (beyond the op field itself). */
  requires?: readonly string[];
  /**
   * Never picked for a call that leaves out the op: it overlaps narrower ops (free covers scale,
   * rotate and move), so it runs only when named.
   */
  namedOnly?: boolean;
  /**
   * A valid call to this op (without `document`). The lint checks it against the schema, the
   * contract test runs it through every editor's binding, and the first one is shown to the AI.
   */
  example?: Record<string, unknown>;
  /** Leaves the photo as it is, in a verb whose other ops change it: the last edit stays the last. */
  readOnly?: true;
  /** This op's scope, when it differs from the verb's (actions: list needs no document). */
  scope?: VerbSpec['scope'];
  /**
   * The calls of a document op that start something new when they name no document (a plan for a new
   * design). Such a call runs with none, whatever is open; one that names a document gets that one.
   * `said` tells the caller so in the verb's `document` field.
   */
  startsBlank?: { when(args: Record<string, unknown>): boolean; said: string };
  /** Runs an editor's own tool with that tool's fields: no shared meaning across editors. */
  native?: boolean;
  /**
   * A Pro op: declared here, so the schema is the engine's, but its code comes from a module's op
   * provider. Left out of tools/list while no provider supplies it; a call to it is then refused
   * with `needs_pro`.
   */
  tier?: 'pro';
}

export interface VerbSpec {
  name: string;
  family: FamilyId;
  title: string;
  description: string;
  /** The discriminator field (`op`, `type`, `mode`), when the verb has several ops. */
  opField?: string;
  /** The op a call that names none and gives no field runs (inspect: the document). */
  defaultOp?: string;
  ops: OpSpec[];
  /** Fields every op of this verb takes (`layer`, `name`), when its ops list their own. */
  common?: readonly string[];
  /**
   * The field that names something this verb made earlier, to re-tune it in place. When a call
   * gives it, the op's `requires` don't apply: the fields left out keep their values.
   */
  editField?: string;
  /**
   * Rewrites a checked call before any editor sees it, the same for every editor: a curves preset
   * becomes the points it stands for. Throws a VerbError to refuse.
   */
  prepare?(op: string, args: Record<string, unknown>): Record<string, unknown>;
  /**
   * The verb's own fields. The verb layer adds `document` (when `scope` is 'document') and
   * `editor` (when the verb can create or open something, or the AI may want to choose).
   */
  input: ObjectSchema;
  /** 'document': acts on one open document. 'none': takes none. 'opens': makes a new one. */
  scope: 'document' | 'none' | 'opens';
  readOnly?: boolean;
  /**
   * Whether some op can delete or overwrite work, a re-edit that replaces earlier settings
   * included. Absent reads as true unless the verb is read-only; false only for a verb that adds.
   */
  destructive?: boolean;
  /** Whether a call may reach outside the editor and the person's files (a report sent to us). */
  openWorld?: boolean;
  /** Activity class for telemetry and the session summary. */
  activity: 'read' | 'mutate' | 'kept_work' | 'meta';
  /** The per-editor tools this verb replaces: the legacy-name map is built from these. */
  replaces: string[];
  /**
   * Editor-native ops: the values of a replaced tool's own discriminator that the verb doesn't
   * normalize, offered as ops that run that tool with its own fields (native.ts).
   */
  native?: NativeSource[];
  /**
   * The verb's guide (decision 97). A verb with one is served lean: its description says when to
   * pick it, and each field shows one short line; `tool_guide` gives the rest.
   */
  guide?: VerbGuide;
}

/** What `tool_guide` adds to a verb beyond its own spec (guide.ts). */
export interface VerbGuide {
  /** Notes on the whole verb: how its ops relate, editor differences, common mistakes. */
  notes?: readonly string[];
  /** Per op: notes, and a sample result recorded from a live run. */
  ops?: Readonly<Record<string, { notes?: readonly string[]; result?: Record<string, unknown> }>>;
  /** A field's short line for the schema, where its first sentence won't do. */
  short?: Readonly<Record<string, string>>;
}

/** Where a verb's editor-native ops come from. */
export interface NativeSource {
  editor: EditorId;
  tool: string;
  /** The tool's own discriminator. Absent for a whole tool mapped to the single op `op`. */
  field?: string;
  /** The op name for a whole tool (no field). */
  op?: string;
  /** Put before each value to make the op name (ps_group's delete becomes group_delete). */
  prefix?: string;
  /** Values the verb already covers under its own ops. */
  exclude?: string[];
  /** camelCase values become snake_case op names (PhotoCraft's channelMixer: channel_mixer). */
  snake?: boolean;
}

/** The scope one op of a verb runs with. */
export function scopeOf(verb: VerbSpec, op: string): VerbSpec['scope'] {
  return verb.ops.find((o) => o.name === op)?.scope ?? verb.scope;
}

/** Whether this call, when it names no document, runs with none, though its op acts on one. */
export function startsBlank(verb: VerbSpec, op: string, args: Record<string, unknown>): boolean {
  return verb.ops.find((o) => o.name === op)?.startsBlank?.when(args) ?? false;
}

/** An adapter: the ops one editor can run, keyed by verb then op. */
export type AdapterBindings = Partial<Record<string, Partial<Record<string, Binding>>>>;

/** A binding that runs its editor directly, with no tool of its own (see `Binding.tool`). */
export function isDirect(b: Binding): boolean {
  return b.tool === undefined;
}

/** Names in a document. A layer, a saved selection and a path may share one. */
export interface DocumentNames {
  /** Layers and groups. */
  layers: string[];
  selections: string[];
  paths: string[];
}

export interface EditorAdapter {
  editor: EditorId;
  /**
   * The ping tool whose registration says this editor's surface is loaded. An editor whose ops
   * run directly registers no such tool: it answers `present` and `ping` itself.
   */
  presenceTool: string;
  /** Whether this editor is switched on and allowed in this edition (direct editors). */
  present?(): boolean;
  /** Connect and report what status shows: the editor's version, and checks that failed. */
  ping?(): Promise<ToolResult>;
  /** A host editor's label, document prefix and place (editors.ts). A built-in editor has its own. */
  description?: Omit<EditorDescription, 'id' | 'presenceTool'>;
  /**
   * Start from a built-in editor's bindings, merged as that editor's are (generated, native and
   * provided ops included). `replace` wins over the base; `omit` drops a whole verb ("export_photo")
   * or one op ("crop default"). Every other op of the base is served as the base serves it: the
   * host keeps its own tools underneath, and asserts at boot which ops run its own code. The
   * module throws when a replacement or an omission names a verb or op the engine doesn't
   * declare, so a misspelled one can't silently fall through to the base.
   */
  derive?: { from: BuiltinEditorId; replace?: AdapterBindings; omit?: readonly string[] };
  bindings: AdapterBindings;
  /** List the editor's open documents (id, name, active). `unsaved`: told only to another device. */
  listDocuments(
    ctx: BindContext
  ): Promise<{ id: string; name: string; active: boolean; unsaved?: boolean }[]>;
  /** Make `doc` the one the editor's own tools act on, when they act on the active document. */
  focus?(doc: DocRef, ctx: BindContext): Promise<void>;
  /**
   * The names in a document that a call can point at, or at least those with letters outside
   * ASCII. Read after `focus` (see respell.ts), and never changes the document.
   */
  documentNames?(doc: DocRef, ctx: BindContext): Promise<DocumentNames>;
  /**
   * Runs a call and the calls put before it as one step of the editor's own undo, where each would
   * be a step of its own.
   */
  together?<T>(run: () => Promise<T>): Promise<T>;
  /**
   * Its object finder takes any words ("the red car"), not only the names of common objects: set by
   * a host whose finder does.
   */
  findsPhrases?: boolean;
  /**
   * How many calls on a document can be undone now, as the editor's record has them. Undefined:
   * not known. Absent: this editor has no undo to count.
   */
  undoable?(doc: DocRef): number | undefined;
  /** Counts the editor's history in verb calls, so `history op=undo` undoes whole calls. */
  history?: HistoryTracker;
  /**
   * True while this call's documents belong to its conversation alone (a host gave the
   * conversation its own editor), so the same id in another conversation is another document.
   */
  documentsPerConversation?(): boolean;
}

/**
 * Notes what each changing verb call did to an editor's own history. The engine calls `before`
 * and `after` around every changing call on a document. Neither may fail the call: a tracker that
 * can't read the history forgets that document's record, and undo then says so.
 */
export interface HistoryTracker {
  before(doc: DocRef, ctx: BindContext): Promise<unknown>;
  /**
   * The adapter's focus and `before` in one round trip, where the editor can do both at once. The
   * engine then skips `focus`. Fails only as focus does (the document isn't open).
   */
  focusAndBefore?(doc: DocRef, ctx: BindContext): Promise<unknown>;
  /**
   * The history as it is, and whether nothing was added to it `since` such a look: how a call that
   * failed after others were put before it is told from one that left part of its work behind.
   */
  look?(ctx: BindContext): Promise<unknown>;
  addedNothing?(ctx: BindContext, since: unknown): Promise<boolean>;
  /** `refused`: the call did none of its own work, so what it added is no edit to undo. */
  after(doc: DocRef, ctx: BindContext, mark: unknown, refused?: boolean): Promise<void>;
  forget(doc: DocRef): void;
}

/**
 * The shared error codes. A refusal carries one as
 * `structuredContent.code`; telemetry counts it as the call's error class.
 */
export const VERB_ERROR_CODES = [
  'bad_input',
  'needs_pro',
  'not_on_this_host',
  'editor_unavailable',
  'unsupported_op',
  'unsupported_field',
  'no_document',
  'ambiguous_document',
  'edit_failed',
  'renamed',
] as const;

export type VerbErrorCode = (typeof VERB_ERROR_CODES)[number];

export class VerbError extends Error {
  constructor(
    message: string,
    readonly code: VerbErrorCode,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'VerbError';
  }
}

export type { Tier };

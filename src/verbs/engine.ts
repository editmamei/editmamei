/**
 * The verb layer: every verb call goes through `VerbEngine.call`, in this order:
 *   correct what the call clearly means is put right (correct/), and the answer says so;
 *   check   the op is one of the verb's, and every field is one that op takes, of the right
 *           type (check-args.ts);
 *   resolve the document (editor-tagged id, or the session's recent one, or the editor's active);
 *   route   to an editor (router.ts) and its binding;
 *   focus   the document, for editors whose own tools act on the active one;
 *   respell names the document stores with their accents spelled the other way (respell.ts);
 *   run     the binding;
 *   show    a picture of the photo, where the call changed how it looks (correct/looks.ts);
 *   wrap    the result in one envelope: the editor, the document, and why that editor.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { delegateApprovalTo, isNestedCall } from '../core/call-approval.js';
import { steadily } from '../core/steady-document.js';
import type { ToolResult, ToolSpec } from '../core/tool-registry.js';
import { CORE_VERBS } from './catalog.js';
import { checkVerbArgs, LAYER_FIELDS, normalizeCall } from './check-args.js';
import {
  aim,
  aims,
  assertUnguarded,
  correctForm,
  correctPhoto,
  correctRules,
  correctStray,
  newInstead,
  movedInstead,
  otherVerb,
  DocReader,
  emptied,
  needsOf,
  rulesEditor,
  settleTarget,
  thingIn,
  toldOf,
  waitsForDocument,
  withCorrections,
  withReadyCall,
  Work,
  type Aimed,
  type Args,
  type SideCall,
} from './correct/index.js';
import { restated } from './adapters/util.js';
import { TakenBack } from './correct/again.js';
import {
  canReplace,
  editName,
  LastEdits,
  REPLACE_LAST,
  REPLACING,
  SAME_OP_ONLY,
  saysReplace,
} from './correct/last.js';
import { withCutOff } from './correct/edges.js';
import { without } from './correct/work.js';
import { repairedAt, roomAround, showsLook } from './correct/looks.js';
import { moves, together, toneIn, ToneWatch, withTone, type Moves } from './correct/tone.js';
import type { Box } from './correct/read.js';
import {
  changesSelection,
  SEEN_PX,
  withLayersListed,
  withPhotoSeen,
  withRegionSeen,
  withSelectionSeen,
} from './correct/seen.js';
import { cellsIn } from './plan/cells.js';
import { PlanDesk, withCheck, type At, type Checked, type PlanSight } from './plan/desk.js';
import type { Size } from './plan/keeper.js';
import { formatDoc, parseDoc } from './documents.js';
import { BUILTIN_EDITORS, type EditorSet, isBuiltinEditor } from './editors.js';
import { guideHint } from './guide-text.js';
import { rewriteLegacyNames } from './legacy.js';
import { respell } from './respell.js';
import type { SurfaceText } from './places.js';
import { parseEditor, Router } from './router.js';
import {
  VerbError,
  type BesideCalls,
  type BindContext,
  type Binding,
  type DocRef,
  type EditorAdapter,
  type EditorId,
  type VerbSpec,
  isDirect,
  scopeOf,
  startsBlank,
} from './types.js';

export interface VerbEngineDeps {
  adapters: readonly EditorAdapter[];
  invoke(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  has(name: string): boolean;
  executeScript?(body: string, timeoutMs?: number): Promise<unknown>;
  defaultEditor?: () => EditorId | undefined;
  /** Whether an editor is known not to be on this computer (router.ts). Absent: every loaded one is here. */
  missing?(editor: EditorId): boolean;
  /** Resolves once `missing` can answer. Awaited only when there are several editors to choose from. */
  lookedForEditors?(): Promise<void>;
  /** A registered tool's spec, for checking editor_options against the tool they reach. */
  spec?(name: string): ToolSpec | undefined;
  /**
   * A successful changing call whose binding ran direct scripts, or ran its editor directly, and no editor tool. Nothing else
   * records that work (inner tool calls are what telemetry counts), so the host records it.
   */
  onScriptWork?(editor: EditorId): void;
  /**
   * The conversation the current call belongs to, where one engine serves several (Connect: one
   * per chat). The last-used document is kept per conversation, so a call that names none never
   * lands on another chat's photo. Absent: one conversation, as on Desktop.
   */
  sessionKey?(): string | undefined;
  /** Whether pictures may go to the AI. Absent: they may. */
  previewsAllowed?(): boolean;
  /** Whether the person wants smaller faults told too (their critic is strict). Read on each use. */
  strictCritic?(): boolean;
}

/** An editor that stopped answering may have done the work all the same: never run it again. */
const UNANSWERED =
  /(did not|didn.t) answer|no answer|timed?[ -]?out|still[ _](running|working)|-1712/i;

/** GIMP says this only once, when a restart lost the open images, so it is always passed on. */
const RESTARTED = 'gimp_session_restarted';

/** A call after the corrections that need no document. */
interface Corrected {
  /** As the caller sent it: what a correction is held against (correct/guard.ts). */
  given: { op: unknown; args: Args };
  op: string;
  args: Args;
  editor: EditorId | undefined;
  /** Only the document can tell the rest. */
  waits: boolean;
}

/** How many conversations' last-used documents are kept; the longest unused go first. */
export const MAX_REMEMBERED_SESSIONS = 500;

interface Recent {
  /** The document this conversation last worked on, for calls that don't name one. */
  doc?: DocRef;
  /** The editor it last worked in. Closing a document leaves it: the user is still there. */
  editor?: EditorId;
}

/** Fields editor_options may never set: the verb layer owns which document a call reaches. */
const DOCUMENT_KEYS = new Set(['image', 'document', 'id']);

/** What the steps of a list did: the last document whose look changed, and the tones of each photo. */
interface Listed {
  doc?: DocRef;
  photo?: string;
  did: Map<string, Set<Moves>>;
  /** The list runs inside another call, whose answer shows none of this. */
  nested: boolean;
  /** What the saves among the steps were found to be. */
  checks: Checked[];
}

/** The size of the file a save wrote, by the fields each editor tells it in. */
function writtenIn(said: Args): Size | undefined {
  const width = said.width ?? said.width_px;
  const height = said.height ?? said.height_px;
  return typeof width === 'number' && typeof height === 'number' ? { width, height } : undefined;
}

/** Calls that leave the photo as it is, whatever else they do. */
const SAVES_OR_CLOSES = new Set(['export_photo', 'close_photo', 'preview']);

export class VerbEngine {
  readonly router: Router;
  /** Each conversation's last-used document and editor, by session key ('' on Desktop). */
  private readonly sessions = new Map<string, Recent>();
  private readonly takenBack = new TakenBack();
  private readonly lastEdits = new LastEdits();
  /** Set around a list of steps: the last document a step changed the look of, and what the steps did. */
  private readonly listed = new AsyncLocalStorage<Listed>();
  /** The tones each photo started with, so an edit that washes it out is told. */
  private readonly tones = new ToneWatch();
  /** What each photo's edit is held to, and how it looked at the start. */
  readonly plans: PlanDesk;

  constructor(private readonly deps: VerbEngineDeps) {
    this.router = new Router(
      deps.adapters,
      deps.has,
      deps.defaultEditor,
      (editor) => deps.missing?.(editor) ?? false
    );
    this.plans = new PlanDesk({
      locate: (args, by) => this.located(args, by),
      key: () => this.keyNow(),
      nameOf: (doc) => formatDoc(doc, this.router.editors),
      sight: (doc) => this.sightOf(doc),
      standing: (photo) => this.tones.standing(photo),
      strict: () => this.deps.strictCritic?.() === true,
      offered: () => this.deps.has('plan_edit'),
    });
  }

  /** Where this host's editors run: an example's values are written for one place. */
  private get places(): SurfaceText {
    const { editors } = this.router;
    return { places: new Set(this.deps.adapters.map((a) => editors.get(a.editor)!.place)) };
  }

  /**
   * Wait until it is known which of several editors are on this computer. A call that names its
   * editor, or its document with the editor's prefix, leaves nothing to choose and does not wait.
   */
  async looked(call: { editor?: unknown; document?: unknown } = {}): Promise<void> {
    if (!this.deps.lookedForEditors || this.router.loaded().length < 2) return;
    if (call.editor || /^\s*[a-z]+:/.test(String(call.document ?? ''))) return;
    await this.deps.lookedForEditors();
  }

  /**
   * The current call's conversation: '' on Desktop (one conversation). Where a host keeps
   * conversations apart, a call it can't place (no key) has none, so it shares no memory.
   */
  private keyNow(): string | undefined {
    if (!this.deps.sessionKey) return '';
    const key = this.deps.sessionKey();
    return typeof key === 'string' && key !== '' ? key : undefined;
  }

  private recentOf(key: string | undefined): Recent {
    return (key === undefined ? undefined : this.sessions.get(key)) ?? {};
  }

  get recentDocument(): DocRef | undefined {
    return this.recentOf(this.keyNow()).doc;
  }

  /**
   * Forget a document (after it is closed), in every conversation that last used it; with
   * `onlyIn`, in that conversation alone (its editor's documents are its own).
   */
  forget(doc: DocRef, onlyIn?: string): void {
    const recents =
      onlyIn === undefined ? [...this.sessions.values()] : [this.sessions.get(onlyIn) ?? {}];
    for (const r of recents) {
      if (r.doc && r.doc.editor === doc.editor && r.doc.id === doc.id) r.doc = undefined;
    }
  }

  /**
   * A document took a new id (a host renumbered it: a reopen after the editor stopped, a restored
   * checkpoint), or is gone (`to` absent). Every conversation that last used it follows; with
   * `onlyIn`, that conversation alone (its editor's documents are its own).
   */
  moveDocument(from: DocRef, to?: DocRef, onlyIn?: string): void {
    for (const d of to ? [from, to] : [from]) {
      const id = `${d.editor}:${d.id}`;
      const gone = (k: string) =>
        onlyIn === undefined ? k === id || k.startsWith(`${id}:`) : k === `${id}:${onlyIn}`;
      this.tones.forgetWhere(gone);
      if (!to) this.plans.forgetWhere(gone);
      // Its plan goes with it.
      else if (d === from) {
        this.plans.rename((k) =>
          gone(k) ? `${to.editor}:${to.id}${k.slice(id.length)}` : undefined
        );
      }
    }
    if (!to) return this.forget(from, onlyIn);
    const recents =
      onlyIn === undefined ? [...this.sessions.values()] : [this.sessions.get(onlyIn) ?? {}];
    for (const r of recents) {
      if (r.doc && r.doc.editor === from.editor && r.doc.id === from.id) r.doc = to;
    }
  }

  /** A conversation ended: drop what it last used. */
  endSession(key: string): void {
    this.sessions.delete(key);
    const own = (k: string) => k.split(':').slice(2).join(':') === key;
    this.tones.forgetWhere(own);
    this.plans.forgetWhere(own);
    this.plans.endSession(key);
  }

  /** Remember the document a conversation used; a call no conversation owns keeps nothing. */
  remember(doc: DocRef, key: string | undefined = this.keyNow()): void {
    if (key === undefined) return;
    // Re-inserted, so the map's order is least recently used first.
    this.sessions.delete(key);
    this.sessions.set(key, { doc, editor: doc.editor });
    while (this.sessions.size > MAX_REMEMBERED_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value as string);
    }
  }

  context(doc?: DocRef, editor?: EditorId): BindContext {
    const described = editor ?? doc?.editor;
    return {
      doc,
      ...(described !== undefined && this.router.editors.has(described)
        ? { editor: this.router.editors.get(described) }
        : {}),
      invoke: this.deps.invoke,
      has: this.deps.has,
      executeScript: this.deps.executeScript,
    };
  }

  /**
   * Where a call would go: the editor and document it would run on, found the way call() finds
   * them, without running anything or focusing a document. Undefined when the call would be
   * refused before it reached an editor. A call that names no document and finds none in this
   * conversation gets the editor's active one, read from the editor.
   */
  async target(
    verb: VerbSpec,
    given: Record<string, unknown>,
    by?: { key: string | undefined }
  ): Promise<{ editor: EditorId; document?: string } | undefined> {
    // Read before anything is awaited: the host's current conversation may change meanwhile.
    const key = by ? by.key : this.keyNow();
    try {
      const { op, args, editor } = await this.corrected(verb, new Work(given));
      let doc = parseDoc(args.document, this.router.here(), this.router.editors);
      const recent = this.recentOf(key);
      const route = this.router.route(verb, op, {
        doc,
        editor,
        recent: recent.doc,
        recentEditor: recent.editor,
        blank: startsBlank(verb, op, args),
      });
      if (scopeOf(verb, op) === 'document' && !doc && !startsBlank(verb, op, args)) {
        if (recent.doc && recent.doc.editor === route.editor) doc = recent.doc;
        else if (!this.deps.sessionKey) doc = await this.activeDocument(route.adapter);
      }
      return {
        editor: route.editor,
        ...(doc ? { document: formatDoc(doc, this.router.editors) } : {}),
      };
    } catch (e) {
      if (e instanceof VerbError) return undefined;
      throw e;
    }
  }

  /** Documents whose history is counted around a whole call by openSpan, not by the calls inside. */
  private readonly spans = new Map<string, object>();

  /** What each point of a document's checklist asks for, in the current call's conversation. */
  askedChecks(document: string): readonly string[] {
    try {
      const doc = parseDoc(document, this.router.here(), this.router.editors);
      return doc ? this.plans.asked(this.photoKey(doc, this.keyNow())) : [];
    } catch (e) {
      // An id of no editor here has no list.
      if (e instanceof VerbError) return [];
      throw e;
    }
  }

  /**
   * Count a document's history for undo around more than the verb call's own work: from now until
   * the returned end(), everything on the document is one verb call, including what an interceptor
   * does on it before and after the call inside. Focuses the document. Undefined when its editor
   * keeps no history record, the document isn't open, or a span is already open on it.
   */
  async openSpan(document: string): Promise<(() => Promise<void>) | undefined> {
    try {
      await this.looked({ document });
      const doc = parseDoc(document, this.router.here(), this.router.editors);
      const adapter = doc && this.deps.adapters.find((a) => a.editor === doc.editor);
      const tracker = adapter?.history;
      if (!doc || !adapter || !tracker) return undefined;
      const k = `${doc.editor}:${doc.id}`;
      if (this.spans.has(k)) return undefined;
      // Held before the first await, so a second open on the document can't slip in meanwhile.
      const token = {};
      this.spans.set(k, token);
      let mark: unknown;
      try {
        if (tracker.focusAndBefore) {
          mark = await tracker.focusAndBefore(doc, this.context(doc));
        } else {
          if (adapter.focus) await adapter.focus(doc, this.context(doc, doc.editor));
          mark = await tracker.before(doc, this.context(doc, doc.editor));
        }
      } catch (e) {
        this.spans.delete(k);
        throw e;
      }
      return async () => {
        if (this.spans.get(k) !== token) return;
        this.spans.delete(k);
        const ctx = this.context(doc, doc.editor);
        try {
          // The history read is the active document's: the work in the span may have left another one active.
          if (adapter.focus) await adapter.focus(doc, ctx);
          await tracker.after(doc, ctx, mark);
        } catch {
          // Closed in the span, or unreadable: nothing to count, and no record to keep.
          tracker.forget(doc);
        }
      };
    } catch (e) {
      if (e instanceof VerbError) return undefined;
      throw e;
    }
  }

  /**
   * Run a list of steps, whose calls show no picture of their own, and answer with one picture of
   * the last document a step changed the look of.
   */
  async withOnePicture(run: () => Promise<ToolResult>): Promise<ToolResult> {
    const nested = isNestedCall('run_steps');
    const last: Listed = { did: new Map(), nested, checks: [] };
    const result = await this.listed.run(last, run);
    // Only the last photo is looked at: what was done to the others goes unmeasured.
    for (const [photo, did] of last.did) {
      if (nested || !last.doc || photo !== last.photo) this.tones.unseen(photo, did);
    }
    if (nested) return result;
    let shown = result;
    if (last.doc) {
      const did = last.photo === undefined ? undefined : last.did.get(last.photo);
      shown = this.plans.withAsk(
        await this.withLook(result, last.doc, [], last.photo, did),
        last.photo
      );
      if (shown !== result) {
        const document = formatDoc(last.doc, this.router.editors);
        shown = { ...shown, structuredContent: { ...shown.structuredContent, document } };
      }
    }
    return this.plans.withChecks(shown, last.checks);
  }

  /**
   * Work on the plan of a photo, beside a call that went well: whatever goes wrong with it, the
   * call's own answer stands.
   */
  private async aside<T>(work: () => T | Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch {
      return undefined;
    }
  }

  /** The document a call names, or the one in use, with the key it is remembered under. */
  private async located(args: Args, by: string | undefined): Promise<At | undefined> {
    const { document, editor } = args;
    const at = await this.target(
      CORE_VERBS.find((v) => v.name === 'preview')!,
      {
        ...(document === undefined ? {} : { document }),
        ...(editor === undefined ? {} : { editor }),
      },
      { key: by }
    ).catch(() => undefined);
    const doc = parseDoc(at?.document, this.router.here(), this.router.editors);
    const photo = doc && this.toneKey(doc, by);
    return doc && photo !== undefined ? { doc, photo } : undefined;
  }

  /** What can be read of a document for a check of its plan. */
  private async sightOf(doc: DocRef): Promise<PlanSight> {
    let why = '';
    const failed = (message: string) => (why = message);
    const there = await this.lookingAt(doc, failed);
    const ctx = there ?? this.context(doc, doc.editor);
    const save = this.router.available(doc.editor, 'export_photo', 'default');
    return {
      reached: there !== undefined,
      // Without the document in front, a read could be of another one.
      read: there
        ? this.reader(doc.editor, ctx, failed)
        : new DocReader(
            async () => undefined,
            () => false
          ),
      unread: async () => {
        try {
          const open = await this.router
            .adapter(doc.editor)
            ?.listDocuments({ ...ctx, doc: undefined });
          return open?.some((d) => d.id === doc.id) ? why : undefined;
        } catch {
          // Nothing says that it is not open.
          return why;
        }
      },
      smallerCopies: save?.fullSizeOnly !== true,
      picture: async (region) => {
        if (!there || !this.measuring()) return undefined;
        try {
          const look = this.router.available(doc.editor, 'preview', 'default');
          const seen = await look?.run({ max_px: SEEN_PX, ...(region ? { region } : {}) }, ctx);
          return seen?.isError ? undefined : seen;
        } catch {
          return undefined;
        }
      },
    };
  }

  /** Pictures are allowed, so what they show may be measured. */
  private measuring(): boolean {
    return this.deps.previewsAllowed?.() !== false;
  }

  /** The key a photo's tones are kept under; none when the call can't be placed in a conversation. */
  private toneKey(doc: DocRef, by: string | undefined): string | undefined {
    const own = this.router.adapter(doc.editor)?.documentsPerConversation?.() === true;
    return own && by === undefined ? undefined : this.photoKey(doc, by);
  }

  /** What a successful call's answer shows of `doc`: the photo, and after undo or redo its layers. */
  private async shown(
    result: ToolResult,
    verb: VerbSpec,
    op: string,
    args: Args,
    doc: DocRef,
    photo: string | undefined,
    by: string | undefined
  ): Promise<ToolResult> {
    const looks = showsLook(verb.name, op, args);
    const did = moves(verb.name, op);
    // A number can come back for another photo: the one opened now starts here.
    if (photo !== undefined && (verb.name === 'open_photo' || verb.name === 'new_canvas')) {
      this.tones.forget(photo);
    }
    const said = result.structuredContent ?? {};
    const list = this.listed.getStore();
    const repaired = verb.name === 'retouch' ? repairedAt(op, args, said) : [];
    if (photo !== undefined && (list ? !list.nested : !isNestedCall(verb.name))) {
      const at = { doc, photo };
      if (!verb.readOnly && !SAVES_OR_CLOSES.has(verb.name)) {
        const call = { verb: verb.name, op, args, said, edits: looks, moves: did, repaired };
        await this.aside(() => this.plans.follow(at, by, call));
      }
      if (verb.name === 'export_photo') {
        // Checked at each save, also between steps: the photo may be closed after it.
        const written = writtenIn(said);
        if (list?.checks.some((c) => this.plans.stillHolds(c, photo, written))) return result;
        const check = await this.aside(() => this.plans.check(at, by, written ? { written } : {}));
        if (list && check) list.checks = withCheck(list.checks, check);
        return list || !check ? result : this.plans.withChecks(result, [check]);
      }
    }
    if (list) {
      if (looks) {
        Object.assign(list, { doc, photo });
        if (photo !== undefined) list.did.set(photo, new Set(list.did.get(photo)).add(did));
      }
      return result;
    }
    if (isNestedCall(verb.name)) return result;
    if (verb.name === 'preview') {
      const plain = args.region === undefined && args.annotations === undefined;
      if (plain && photo !== undefined && !this.tones.knows(photo) && this.measuring()) {
        const now = toneIn(result);
        if (now) this.tones.looked(photo, now);
      }
      if (plain && photo !== undefined && this.measuring()) {
        await this.aside(() => this.plans.looked(photo, result));
      }
      return result;
    }
    // With selected_only the region's picture would show more than was measured.
    const pictured = args.region !== undefined && args.selected_only !== true;
    if (verb.name === 'get_histogram' && pictured && this.measuring()) {
      const ctx = await this.lookingAt(doc);
      const look = this.router.available(doc.editor, 'preview', 'default');
      return ctx && look ? withRegionSeen(result, (a) => look.run(a, ctx), args.region) : result;
    }
    let told = result;
    if (verb.name === 'history' && (op === 'undo' || op === 'redo')) {
      told = await this.withLayers(told, doc);
    }
    if (!looks) return told;
    const shown = await this.withLook(told, doc, repaired, photo, [did]);
    return this.plans.withAsk(shown, photo);
  }

  /**
   * The context for reading `doc`, made the one the editor acts on. Undefined when it can't be, and
   * `why` is told what the editor said.
   */
  private async lookingAt(
    doc: DocRef,
    why?: (message: string) => void
  ): Promise<BindContext | undefined> {
    const ctx = this.context(doc, doc.editor);
    try {
      await this.deps.adapters.find((a) => a.editor === doc.editor)?.focus?.(doc, ctx);
      return ctx;
    } catch (e) {
      if (e instanceof Error) why?.(e.message);
      return undefined;
    }
  }

  private async withLayers(result: ToolResult, doc: DocRef): Promise<ToolResult> {
    const ctx = await this.lookingAt(doc);
    if (!ctx) return result;
    try {
      return withLayersListed(result, await this.reader(doc.editor, ctx).layers());
    } catch {
      return result;
    }
  }

  /**
   * The result with a picture of `doc` as it stands, of the part around `places` when there are
   * some. As it was when pictures are off, or there is none to show: the call itself went well.
   */
  private async withLook(
    result: ToolResult,
    doc: DocRef,
    places: readonly Box[] = [],
    photo?: string,
    did: Iterable<Moves> = []
  ): Promise<ToolResult> {
    const unmeasured = (r: ToolResult): ToolResult => {
      if (photo !== undefined) this.tones.unseen(photo, did);
      return r;
    };
    if (!this.measuring()) return unmeasured(result);
    const ctx = await this.lookingAt(doc);
    if (!ctx) return unmeasured(result);
    let part: Box | undefined;
    if (places.length) {
      const size = await this.reader(doc.editor, ctx)
        .size()
        .catch(() => undefined);
      part = size && roomAround(places, size);
    }
    let seen: ToolResult | undefined;
    const shown = await withPhotoSeen(
      result,
      async (a) =>
        (seen = await this.router.available(doc.editor, 'preview', 'default')?.run(a, ctx)),
      part
    );
    // A part of the photo says nothing of the whole.
    const now = part || shown === result || photo === undefined ? undefined : toneIn(seen);
    const all = together(did);
    if (!now || !all) return unmeasured(shown);
    const strict = this.deps.strictCritic?.() === true;
    const cells = cellsIn(seen);
    const cast = cells && (await this.aside(() => this.plans.seen(photo!, cells, all)));
    return withTone(
      withTone(shown, this.tones.after(photo!, now, all, strict)),
      cast && `${cast} Keep it only if that look was asked for.`
    );
  }

  /** Each call is held to the document it works on, as a step of a list too. */
  call(verb: VerbSpec, args: Record<string, unknown>): Promise<ToolResult> {
    return steadily(() => this.callHeld(verb, args));
  }

  private async callHeld(verb: VerbSpec, args: Record<string, unknown>): Promise<ToolResult> {
    const asked = args[REPLACE_LAST];
    if (asked === undefined || !REPLACING.has(verb.name)) return this.once(verb, args);
    const replace = saysReplace(asked);
    if (replace === undefined) {
      return errorResult(
        new VerbError(`Nothing was changed: ${REPLACE_LAST} is true or false.`, 'bad_input', {
          fields: [REPLACE_LAST],
        })
      );
    }
    const plain = without(args, [REPLACE_LAST]);
    return replace ? this.inPlaceOfLast(verb, plain) : this.once(verb, plain);
  }

  /**
   * The key of a photo in what is remembered of its edits. Editors that each conversation has its
   * own of number their photos alike.
   */
  private photoKey(doc: DocRef, by: string | undefined): string {
    const own = this.router.adapter(doc.editor)?.documentsPerConversation?.() === true;
    return `${doc.editor}:${doc.id}${own ? `:${by ?? ''}` : ''}`;
  }

  /**
   * The call in place of the last edit (correct/last.ts). The edit it replaces is put back when
   * this one fails, unless the editor stopped answering: it may have made it all the same.
   */
  private async inPlaceOfLast(verb: VerbSpec, args: Args): Promise<ToolResult> {
    const by = this.keyNow();
    const refuse = (why: string): ToolResult =>
      errorResult(new VerbError(`Nothing was changed: ${why}`, 'bad_input', { replaced: false }));
    const kept = (r: ToolResult, note: string): ToolResult =>
      withNote(r, note, { replaced: false });

    let op: string;
    let editor: EditorId;
    let doc: DocRef | undefined;
    let thing: string | undefined;
    try {
      const w = new Work(args);
      ({ op } = await this.corrected(verb, w));
      const at = await this.target(verb, args);
      if (!at?.document) return this.once(verb, args);
      ({ editor } = at);
      doc = parseDoc(at.document, this.router.here(), this.router.editors)!;
      thing = aims(w.args) ? thingIn(w.args) : undefined;
    } catch (e) {
      if (!(e instanceof VerbError)) throw e;
      return kept(await this.once(verb, args), 'The last edit is still there.');
    }
    const adapter = this.router.adapter(editor);
    const label = this.router.editors.label(editor);
    if (!adapter || !canReplace(adapter)) {
      return refuse(
        `${REPLACE_LAST} can't take the last edit back in ${label} here. Remove or re-tune that edit, or send this without ${REPLACE_LAST} to add another.`
      );
    }
    // The same photo from here on, whatever other calls make the current one meanwhile.
    const here = { ...args, document: formatDoc(doc, this.router.editors) };
    const k = this.photoKey(doc, by);
    const last = this.lastEdits.get(k);
    const own = last !== undefined && by !== undefined && last.by === by;
    const name = last ? editName(last.verb, this.opFieldOf(last.verb), last.op) : '';
    if (own && last.undone && last.verb === verb.name) {
      return kept(
        await this.once(verb, here),
        `${name} was undone already, so nothing was replaced.`
      );
    }
    const inTheWay = `the last edit on this photo isn't one by ${verb.name} that can be taken back. Delete or re-tune the edit to replace, or send this without ${REPLACE_LAST} to add another.`;
    const stillLast = () =>
      this.lastEdits.get(k) === last && !last?.covered && undoableIn(adapter, doc) === last?.count;
    // Around a whole call of a host's, the history is counted from outside: an undo in it is not.
    if (!own || last.undone || !stillLast() || this.spans.has(`${doc.editor}:${doc.id}`)) {
      return refuse(inTheWay);
    }
    if (last.verb !== verb.name) {
      return refuse(
        `the last edit was ${name}, not ${verb.name}, and ${REPLACE_LAST} takes back only the last one. Send this without ${REPLACE_LAST}, or take back both with history op=undo first.`
      );
    }
    const edits = verb.editField !== undefined && args[verb.editField] !== undefined;
    if (edits || (SAME_OP_ONLY.has(verb.name) && last.op !== op)) {
      return kept(await this.once(verb, here), `${name} was kept, as this changes what is there.`);
    }
    // A thing the editor has not found yet is looked for while nothing is taken back.
    if (thing !== undefined && thing !== last.thing) {
      const looked = await this.once(verb, here, true);
      if (looked.isError) return kept(looked, `${name} is still there.`);
    }

    // Some editors restore a checkpoint as another document.
    let at: DocRef = doc;
    let reason = '';
    const step = async (
      o: string,
      a: Args = {},
      more: Partial<BindContext> = {}
    ): Promise<Args | undefined> => {
      reason = '';
      const ctx = this.context(at, editor);
      try {
        await adapter.focus?.(at, ctx);
        return await this.side(editor, { ...ctx, ...more }, 'history', o, a, (m) => {
          reason = m;
        });
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
        return undefined;
      }
    };
    // A call that fails part way can leave nothing to redo, so the photo as it is now is kept too.
    let saved: unknown;
    if (this.router.available(editor, 'history', 'checkpoint')) {
      saved = (await step('checkpoint'))?.checkpoint_id;
      if (saved === undefined) return refuse(`${name} could not be kept safe first. ${reason}`);
    }
    const drop = async () => {
      if (saved !== undefined) await step('delete', { checkpoint_id: saved });
    };
    const keeps = saved === undefined ? {} : { checkpoint_id: saved };
    const wayBack =
      saved === undefined
        ? ''
        : ` history op=restore checkpoint_id=${String(saved)} has the photo with it.`;
    // Another call may have edited the photo while these were awaited.
    if (!stillLast()) {
      await drop();
      return refuse(inTheWay);
    }
    // Its count is checked again where the undo runs: an edit made meanwhile must not go for this one.
    if (!(await step('undo', { steps: 1 }, { undoableIs: last.count }))) {
      const why = reason;
      if (UNANSWERED.test(why)) {
        this.lastEdits.forget(k);
        return errorResult(
          new VerbError(
            `Look at the photo first: ${name} was to be taken back, and ${label} stopped answering, so it may or may not be there. The new edit was not made.${wayBack} ${why}`,
            'edit_failed',
            { replaced: false, ...keeps }
          )
        );
      }
      await drop();
      return refuse(`${name} could not be taken back. ${why}`);
    }
    this.lastEdits.moved(k, 'undo', 1);
    const toned = this.toneKey(doc, by);
    let asPlanned: (() => void) | undefined;
    if (toned !== undefined) {
      asPlanned = this.plans.mark(toned);
      const photo = { doc, photo: toned };
      await this.aside(() => this.plans.tookBack(photo));
    }
    // Compared from where an edit of the tones left it, but not from a look that is gone again.
    if (toned !== undefined) this.tones.unseen(toned, [moves(last.verb, last.op)]);
    const recount = this.takenBack.kept(k);
    const told = this.takenBack.after(k, HISTORY, 'undo', { steps: 1 });

    let result: ToolResult;
    try {
      result = await this.once(verb, here);
    } catch (e) {
      // Whatever went wrong, the edit that was taken back has to be dealt with.
      result = errorResult(
        new VerbError(e instanceof Error ? e.message : String(e), 'edit_failed')
      );
    }
    if (!result.isError) {
      await drop();
      const said = `This is in place of the last edit (${name}).${told ? ` ${told}` : ''}`;
      return withNote(result, said, { replaced: true });
    }
    recount();
    const failed = (result.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ');
    // An edit that another call made since would go with a step back to before it.
    const another = this.lastEdits.get(k) !== last;
    if (another || UNANSWERED.test(failed)) {
      if (!another) this.lastEdits.forget(k);
      const why = another
        ? 'and another edit was made since, so it was not put back'
        : 'and this one may have been made: look at the photo before the next edit';
      return withNote(result, `${name} was taken back before this, ${why}.${wayBack}`, {
        replaced: false,
        last_edit: 'taken_back',
        ...keeps,
      });
    }
    const redone = await step('redo', { steps: 1 });
    const back =
      redone ?? (saved !== undefined ? await step('restore', { checkpoint_id: saved }) : undefined);
    if (!back) {
      this.lastEdits.forget(k);
      return withNote(
        result,
        `${name} was taken back before this and could not be put back.${wayBack}`,
        { replaced: false, last_edit: 'taken_back', ...keeps }
      );
    }
    asPlanned?.();
    const restored =
      typeof back.document === 'string'
        ? parseDoc(back.document, [editor], this.router.editors)
        : undefined;
    const moved = restored !== undefined && restored.id !== doc.id;
    const again = !moved && !last.covered && undoableIn(adapter, doc) === last.count;
    if (again) delete last.undone;
    else this.lastEdits.forget(k);
    if (moved) {
      this.takenBack.forget(k);
      at = restored;
      this.moveDocument(doc, at, adapter.documentsPerConversation?.() === true ? by : undefined);
    }
    await drop();
    const now = again
      ? ''
      : " Undo can't step back past this any more: to change that edit, delete or re-tune it.";
    const document = formatDoc(at, this.router.editors);
    const where = moved ? ` It is ${document} now: use that from here on.` : '';
    return withNote(result, `The photo is as it was, with ${name} still there.${where}${now}`, {
      replaced: false,
      last_edit: 'kept',
      ...(moved ? { document } : {}),
    });
  }

  private opFieldOf(verb: string): string | undefined {
    return CORE_VERBS.find((v) => v.name === verb)?.opField;
  }

  /** One call. `look`: only as far as finding what it names; the edit itself is not made. */
  private async once(
    verb: VerbSpec,
    args: Record<string, unknown>,
    look = false
  ): Promise<ToolResult> {
    const w = new Work(args);
    const at: { op?: string; editor?: EditorId } = {};
    try {
      return withCorrections(await this.callUnsafe(verb, w, at, look), w);
    } catch (e) {
      if (e instanceof Found) {
        if (!w.left.length) return { content: [] };
        const undone = 'What was selected before could not be put back, so the edit was not made.';
        return withCorrections(errorResult(new VerbError(undone, 'edit_failed')), w, true);
      }
      if (!(e instanceof VerbError)) throw e;
      const offered = (v: string, op: string): boolean =>
        this.router.loaded().some((a) => !!this.router.available(a, v, op));
      const ready =
        at.op === undefined
          ? otherVerb(verb, w.args, e, offered)
          : (newInstead(verb, args, e) ??
            movedInstead(verb, w.args, e, offered) ??
            withReadyCall(verb, at.op, w, at.editor, e, this.places));
      const told = ready === e ? teach(verb, w.args, e) : ready;
      return withCorrections(errorResult(told), w, true);
    }
  }

  /**
   * The call put right as far as the call itself shows it, and checked. What only the document can
   * tell is left (`waits`): the caller reads it once it knows the document. An editor that can't be
   * chosen is reported after the check, as a wrong field is the more useful thing to hear.
   */
  private async corrected(
    verb: VerbSpec,
    w: Work,
    at: { op?: string; editor?: EditorId } = {}
  ): Promise<Corrected> {
    w.args = normalizeCall(verb, w.args);
    const given = { op: verb.opField ? w.args[verb.opField] : undefined, args: w.args };
    correctForm(verb, w);
    if (w.changed) w.args = normalizeCall(verb, w.args);
    let op = this.opOf(verb, w.args);
    at.op = op;
    const needs = needsOf(verb);
    let editor: EditorId | undefined;
    let problem: unknown;
    const choose = async () => {
      try {
        await this.looked(w.args);
        editor = parseEditor(w.args.editor, this.router.editors);
        const doc = parseDoc(w.args.document, this.router.here(), this.router.editors);
        const recent = this.recentOf(this.keyNow());
        const route = this.router.route(verb, op, {
          doc,
          editor,
          recent: recent.doc,
          recentEditor: recent.editor,
          blank: startsBlank(verb, op, w.args),
        });
        at.editor = rulesEditor(route.adapter, verb.name, op);
        problem = undefined;
      } catch (e) {
        problem = e;
      }
    };
    await choose();
    settleTarget(w);
    op = await correctRules(verb, op, needs, at.editor, w);
    correctStray(verb, op, w);
    op = await correctRules(verb, op, needs, at.editor, w);
    if (emptied(op, needs, at.editor, w)) {
      w.reset(given.args);
      op = this.opOf(verb, w.args);
    }
    if (op !== at.op) {
      at.op = op;
      await choose();
    }
    const decides = assertUnguarded(verb, given, op, w);
    const waits =
      !decides &&
      problem === undefined &&
      (aims(w.args) || waitsForDocument(verb, op, needs, at.editor, w.args));
    const args = waits ? w.args : this.checked(verb, op, w.args);
    if (problem !== undefined) throw problem;
    return { given, op, args, editor, waits };
  }

  /** The last check before an editor sees the call. */
  private checked(verb: VerbSpec, op: string, args: Args): Args {
    const missing = (verb.input.required ?? []).find(
      (k) => k !== verb.opField && (args[k] === undefined || args[k] === null)
    );
    if (missing) throw new VerbError(`Missing required argument: ${missing}`, 'bad_input');
    const checked = checkVerbArgs(verb, op, args);
    return verb.prepare ? verb.prepare(op, checked) : checked;
  }

  /** Runs another verb of the same editor on the call's document. Undefined when it can't. */
  private async side(
    editor: EditorId,
    ctx: BindContext,
    verb: string,
    op: string,
    args: Args,
    why?: (message: string) => void
  ): Promise<Args | undefined> {
    const spec = CORE_VERBS.find((v) => v.name === verb);
    const binding = this.router.available(editor, verb, op);
    if (!spec || !binding) return undefined;
    try {
      const checked = this.checked(spec, op, {
        ...args,
        ...(spec.opField ? { [spec.opField]: op } : {}),
      });
      const r = await binding.run(checked, ctx);
      if (!r.isError) return (r.structuredContent ?? {}) as Args;
      const said = r.content?.find((c) => c.type === 'text');
      if (said?.type === 'text') why?.(said.text);
    } catch (e) {
      if (e instanceof Error) why?.(e.message);
      if (e instanceof VerbError && e.message.includes(RESTARTED)) throw e;
    }
    return undefined;
  }

  /** Other verbs and documents of the same editor, for a binding that needs them (types.ts). */
  private besideCalls(adapter: EditorAdapter, ctx: BindContext): BesideCalls {
    const { editor } = adapter;
    const at = async (doc: DocRef): Promise<BindContext> => {
      const there = { ...ctx, doc };
      await adapter.focus?.(doc, there);
      return there;
    };
    return {
      at,
      run: async (verb, op, args, doc) => {
        const spec = CORE_VERBS.find((v) => v.name === verb);
        const binding = this.router.available(editor, verb, op);
        if (!spec || !binding) {
          throw new VerbError(
            `${this.router.editors.label(editor)} can't do ${verb} ${op} here.`,
            'unsupported_op'
          );
        }
        const checked = this.checked(spec, op, {
          ...args,
          ...(spec.opField ? { [spec.opField]: op } : {}),
        });
        return binding.run(checked, doc ? await at(doc) : { ...ctx, doc: undefined });
      },
      open: async () => (await adapter.listDocuments({ ...ctx, doc: undefined })).map((d) => d.id),
      parse: (id) => {
        const doc = parseDoc(id, [editor], this.router.editors);
        if (doc?.editor === editor) return doc;
        throw new VerbError(
          `${String(id)} is not a photo open in ${this.router.editors.label(editor)}. Give the photo's file_path instead.`,
          'bad_input'
        );
      },
    };
  }

  /** `why` is told what a read that failed said. */
  private reader(editor: EditorId, ctx: BindContext, why?: (message: string) => void): DocReader {
    return new DocReader(
      (verb, op, args) => this.side(editor, ctx, verb, op, args, why),
      (verb, op) => this.router.available(editor, verb, op) !== undefined
    );
  }

  /** Runs a call that a correction put before or after the call itself. */
  private async beside(
    s: SideCall,
    editor: EditorId,
    ctx: BindContext,
    result: Args,
    why?: (message: string) => void
  ): Promise<Args | undefined> {
    const args =
      typeof s.args === 'function' ? await s.args(result, this.reader(editor, ctx)) : s.args;
    return args && this.side(editor, ctx, s.verb, s.op, args, why);
  }

  /** Runs a call, and once more when its refusal turns out to be something `mend` can put right. */
  private async withASecondTry(
    attempt: () => Promise<ToolResult>,
    mend: (code: string | undefined) => Promise<boolean>
  ): Promise<ToolResult> {
    try {
      const result = await attempt();
      if (!result.isError) return result;
      const { code } = (result.structuredContent ?? {}) as { code?: unknown };
      const text = (result.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ');
      if (UNANSWERED.test(text)) return result;
      if (!(await mend(typeof code === 'string' ? code : undefined))) return result;
    } catch (e) {
      if (!(e instanceof VerbError) || e.message.includes(RESTARTED)) throw e;
      if (e instanceof Found || UNANSWERED.test(e.message)) throw e;
      if (!(await mend(e.code))) throw e;
    }
    return attempt();
  }

  private async callUnsafe(
    verb: VerbSpec,
    w: Work,
    at: { op?: string; editor?: EditorId },
    look: boolean
  ): Promise<ToolResult> {
    const first = await this.corrected(verb, w, at);
    const { editor, given } = first;
    let { op, args } = first;
    // Read once: the host's current conversation may change while this call awaits its editor.
    const key = this.keyNow();
    let doc = parseDoc(args.document, this.router.here(), this.router.editors);
    const recent = this.recentOf(key);
    const routed = () =>
      this.router.route(verb, op, {
        doc,
        editor,
        recent: recent.doc,
        recentEditor: recent.editor,
        blank: startsBlank(verb, op, args),
      });
    let route = routed();

    // A new design has no document: the one last used is a photo of its own, and stays one.
    if (scopeOf(verb, op) === 'document' && !doc && !startsBlank(verb, op, args)) {
      if (recent.doc && recent.doc.editor === route.editor) doc = recent.doc;
      else if (this.deps.sessionKey) {
        // The editor's active document may be another conversation's: name one instead.
        throw new VerbError(
          `This conversation has no document open in ${this.router.editors.label(route.editor)}. Open one with open_photo, or say which with document.`,
          'no_document'
        );
      } else doc = await this.activeDocument(route.adapter);
    }
    const reader = () => {
      const { editor: id } = route;
      return this.reader(id, this.context(doc, id));
    };
    let aimed: Aimed | undefined;
    if (first.waits) {
      // The rest of the call depends on the document, so it is looked at first.
      if (doc && route.adapter.focus) {
        await route.adapter.focus(doc, this.context(doc, route.editor));
      }
      op = await correctRules(verb, op, needsOf(verb), at.editor, w, reader());
      assertUnguarded(verb, given, op, w);
      args = this.checked(verb, op, w.args);
      if (op !== first.op) {
        at.op = op;
        route = routed();
        at.editor = rulesEditor(route.adapter, verb.name, op);
      }
      aimed = await aim(verb.name, w, reader(), route.adapter.findsPhrases);
      if (aimed) args = this.checked(verb, op, w.args);
    }

    const options = this.editorOptions(args.editor_options, route.binding, route.editor);
    const ctx = this.context(doc, route.editor);
    const unused = new Set(options ? Object.keys(options) : []);
    if (options) {
      const reach = new Set(toolsOf(route.binding));
      const invoke = ctx.invoke;
      ctx.invoke = (tool, a) => {
        if (!reach.has(tool)) return invoke(tool, a);
        const accepts = this.fieldsOf(tool);
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(options)) {
          // What the binding sets itself wins: an option never changes a normalized field.
          if (accepts.has(k) && !(k in a)) {
            extra[k] = v;
            unused.delete(k);
          }
        }
        return invoke(tool, { ...a, ...extra });
      };
    }

    // Count what a changing call does to the editor's history, so undo can take back whole calls.
    // Not around close_photo: the document is gone after it, and its record with it. Not inside an
    // open span: the span counts this call together with the work around it.
    const tracker =
      doc &&
      !verb.readOnly &&
      verb.name !== 'history' &&
      verb.name !== 'close_photo' &&
      !this.spans.has(`${doc.editor}:${doc.id}`) &&
      scopeOf(verb, op) === 'document'
        ? route.adapter.history
        : undefined;
    // Focus, then the history before the call: one round trip where the editor can do both.
    let mark: unknown;
    if (doc && tracker?.focusAndBefore) {
      mark = await tracker.focusAndBefore(doc, this.context(doc));
    } else {
      if (doc && route.adapter.focus) {
        await route.adapter.focus(doc, this.context(doc, route.editor));
      }
      if (tracker) mark = await tracker.before(doc!, ctx);
    }
    const couldUndo = doc && undoableIn(route.adapter, doc);
    // A tool that asks the person first (relight spends Adobe credits) may ask in this verb's
    // place, when the client called this verb itself.
    if (route.binding.tool) delegateApprovalTo(verb.name, route.binding.tool);
    // Count what the binding itself runs (not the history reads around it): a changing call made
    // only of direct scripts reaches no editor tool, so onScriptWork records its work.
    let invoked = 0;
    let scripted = 0;
    const run = ctx.executeScript;
    const deferred: Array<() => Promise<void>> = [];
    const runCtx: BindContext = {
      ...ctx,
      documentAssumed: args.document === undefined,
      defer: (step) => {
        deferred.push(step);
      },
      invoke: (tool, a) => {
        invoked += 1;
        return ctx.invoke(tool, a);
      },
      ...(run
        ? {
            executeScript: (body: string, timeoutMs?: number) => {
              scripted += 1;
              return run(body, timeoutMs);
            },
          }
        : {}),
    };
    runCtx.beside = this.besideCalls(route.adapter, runCtx);
    const settle = async () => {
      for (const step of deferred.splice(0).reverse()) {
        try {
          await step();
        } catch {
          // A clean-up step never fails the call.
        }
      }
    };
    // editor_options are the call's own: the calls beside it get none.
    const plain = this.context(doc, route.editor);
    const undo: SideCall[] = [];
    let ran = 0;
    // A step that stopped answering may still land, so nothing can be put back for sure.
    let unsure = false;
    // Whether the call's own work began, and not only what goes before it.
    let started = false;
    // The history once the calls before it are through, to tell what the call itself added.
    let since: unknown;
    const attempt = async (): Promise<ToolResult> => {
      try {
        for (; ran < w.before.length; ran++) {
          const s = w.before[ran]!;
          let reason = '';
          const why = (m: string) => {
            reason = ` ${m}`;
          };
          const made = await this.beside(s, route.editor, plain, {}, why);
          const wrong = made && (await s.check?.(made, this.reader(route.editor, plain)));
          if (!made || wrong) {
            unsure = !made && UNANSWERED.test(reason);
            if ((unsure || s.undoAlways) && s.undo) undo.push(s.undo);
            if (!unsure && s.refuse) throw new VerbError(s.refuse(wrong ?? reason), 'edit_failed');
            throw new VerbError(
              `${unsure ? `Check the photo: ${verb.name} did not run, but the step before it may have` : 'Nothing was changed'}: this needs ${s.verb} ${s.op} first, and that failed.${reason}`,
              'edit_failed'
            );
          }
          if (s.undo) undo.push(s.undo);
        }
        if (look) throw new Found();
        if (!started && w.before.length) since = await tracker?.look?.(ctx);
        started = true;
        const inner = Object.fromEntries(
          Object.entries(args).filter(([k]) => !LAYER_FIELDS.has(k))
        );
        return await route.binding.run(
          await this.asDocumentSpells(verb, op, inner, doc, route.adapter),
          runCtx
        );
      } finally {
        await settle();
      }
    };
    let worked = false;
    const carry = async (): Promise<ToolResult> => {
      let result: ToolResult;
      try {
        result = await this.withASecondTry(attempt, async (code) => {
          const { args: was } = w;
          if (!(await correctPhoto(verb, op, needsOf(verb), at.editor, w, reader(), code))) {
            return false;
          }
          assertUnguarded(verb, given, op, w);
          if (w.args !== was) args = this.checked(verb, op, w.args);
          return true;
        });
        worked = !result.isError;
        if (worked && w.after.length) {
          const made = (result.structuredContent ?? {}) as Args;
          const on =
            typeof made.document === 'string'
              ? parseDoc(made.document, [route.editor], this.router.editors)
              : doc;
          for (const s of w.after) {
            const then = await this.beside(s, route.editor, this.context(on, route.editor), made);
            if (!then) {
              w.notDone.push(s.told?.lost ?? `${s.verb} ${s.op} after it (it failed)`);
              continue;
            }
            const { bounds } = then;
            const moved = s.moves && bounds !== undefined;
            // An answer in words names the box too, and that one can't be put right.
            if (s.told)
              w.adjusted.push(`${s.told.done}${moved ? `, now at ${JSON.stringify(bounds)}` : ''}`);
            if (moved) result = restated(result, { bounds });
          }
        }
        if (worked && changesSelection(verb.name, op, args)) {
          // Inside the counted history: Photoshop draws it from a channel it adds and removes.
          result = await withSelectionSeen(
            result,
            async (a) =>
              this.router.available(route.editor, 'selection_preview', 'default')?.run(a, plain),
            this.deps.previewsAllowed?.() !== false
          );
        }
      } finally {
        const idle =
          !started || (!worked && !!since && (await tracker?.addedNothing?.(ctx, since)) === true);
        const back = undo.reverse().filter((s) => !(s.onlyIfFailed && worked));
        while (!unsure && back.length && (await this.beside(back[0]!, route.editor, plain, {})))
          back.shift();
        // What comes after a step that failed may throw away what that step still needs.
        if (back.length) {
          const calls = back.map((s) => `${s.verb} ${s.op} ${JSON.stringify(s.args)}`);
          w.left.push(
            `${unsure ? 'to put things back, if that step landed' : 'putting things back failed; still to do'}: ${calls.join(', then ')}`
          );
        }
        if (tracker) await tracker.after(doc!, ctx, mark, idle);
        if (!worked && doc && undoableIn(route.adapter, doc) !== couldUndo) {
          this.lastEdits.cover(this.photoKey(doc, key));
        }
      }
      return result;
    };
    const { together } = route.adapter;
    let result = await (w.before.length && together ? together(carry) : carry());
    if (worked && aimed) {
      const { text, target } = toldOf(aimed, !w.left.length);
      result = {
        ...result,
        content: [...(result.content ?? []), { type: 'text', text }],
        structuredContent: { ...(result.structuredContent ?? {}), target },
      };
    }
    if (worked && verb.name === 'text') result = await withCutOff(result, reader());
    if (worked && doc && !verb.readOnly && scopeOf(verb, op) === 'document') {
      const k = this.photoKey(doc, key);
      const count = undoableIn(route.adapter, doc);
      // One that looks or saves is no edit, unless the editor's history says it did something.
      const looked = verb.ops.find((o) => o.name === op)?.readOnly === true && count === couldUndo;
      if (verb.name === 'history') this.lastEdits.moved(k, op, args.steps);
      else if (count !== undefined && !looked) {
        const thing = aimed?.thing;
        this.lastEdits.made(
          k,
          { by: key, verb: verb.name, op, count, ...(thing ? { thing } : {}) },
          couldUndo
        );
      }
      const told = looked ? undefined : this.takenBack.after(k, verb, op, args);
      if (told) {
        result = { ...result, content: [...(result.content ?? []), { type: 'text', text: told }] };
      }
    }
    const direct = isDirect(route.binding);
    if (
      !result.isError &&
      verb.activity === 'mutate' &&
      (scripted > 0 || direct) &&
      invoked === 0
    ) {
      this.deps.onScriptWork?.(route.editor);
    }
    if (unused.size) {
      const list = [...unused];
      result = {
        ...result,
        content: [
          ...(result.content ?? []),
          { type: 'text', text: `editor_options not used on this path: ${list.join(', ')}.` },
        ],
        structuredContent: { ...(result.structuredContent ?? {}), editor_options_unused: list },
      };
    }

    // A binding that opened or created a document reports it in `document`; remember it.
    const sc = (result.structuredContent ?? {}) as Record<string, unknown>;
    const produced =
      typeof sc.document === 'string'
        ? parseDoc(sc.document, [route.editor], this.router.editors)
        : doc;
    if (!result.isError && produced) {
      if (verb.name === 'close_photo') {
        // A conversation's own documents are forgotten in that conversation only, and in none
        // when the call can't be placed in one.
        if (route.adapter.documentsPerConversation?.() !== true) this.forget(produced);
        else if (key !== undefined) this.forget(produced, key);
        route.adapter.history?.forget(produced);
        this.spans.delete(`${produced.editor}:${produced.id}`);
        const k = this.photoKey(produced, key);
        this.takenBack.forget(k);
        this.lastEdits.forget(k);
        this.tones.forget(k);
        this.plans.forget(k);
        // PhotoCraft numbers its photos by their place, so the ones after this are others now.
        const others = produced.editor === 'photocraft';
        if (others) {
          const numbered = (d: string) => d.startsWith('photocraft:');
          this.lastEdits.forgetWhere(numbered);
          this.takenBack.forgetWhere(numbered);
          this.tones.forgetWhere(numbered);
          this.plans.forgetWhere(numbered);
        }
        const list = this.listed.getStore();
        const at = list?.doc;
        const gone = others ? Number(at?.id) >= Number(produced.id) : at?.id === produced.id;
        if (list && at?.editor === produced.editor && gone) {
          list.doc = undefined;
        }
      } else this.remember(produced, key);
    }
    // A call that acts on no open document has one to show only when its result names it.
    if (
      !result.isError &&
      produced &&
      (scopeOf(verb, op) === 'document' || typeof sc.document === 'string')
    ) {
      const photo = this.toneKey(produced, key);
      const was = doc && this.toneKey(doc, key);
      // A step back can give the document a new number: its plan goes with it.
      if (verb.name === 'history' && was !== photo) {
        this.plans.rename((k) => (k === was ? photo : undefined));
      }
      result = await this.shown(result, verb, op, args, produced, photo, key);
    }
    return envelope(result, route.editor, produced, route.why, this.router.editors);
  }

  /**
   * The arguments with names spelled as the document spells them; as given when it can't be read.
   * GIMP says only once that a restart lost the open images, so that failure is passed on.
   */
  private async asDocumentSpells(
    verb: VerbSpec,
    op: string,
    args: Record<string, unknown>,
    doc: DocRef | undefined,
    adapter: EditorAdapter
  ): Promise<Record<string, unknown>> {
    if (!doc || !adapter.documentNames) return args;
    try {
      return await respell(verb.name, op, args, () =>
        adapter.documentNames!(doc, this.context(doc, adapter.editor))
      );
    } catch (e) {
      if (e instanceof VerbError && e.message.includes(RESTARTED)) throw e;
      return args;
    }
  }

  private fieldsOf(tool: string): Set<string> {
    return new Set(Object.keys(this.deps.spec?.(tool)?.inputSchema.properties ?? {}));
  }

  /**
   * Check editor_options before anything runs: a plain object whose every key some tool this
   * binding may run accepts. A key no tool takes is refused, never dropped.
   */
  private editorOptions(
    value: unknown,
    binding: Binding,
    editor: EditorId
  ): Record<string, unknown> | undefined {
    if (value === undefined || value === null) return undefined;
    if (!isBuiltinEditor(editor)) {
      throw new VerbError(
        `${this.router.editors.label(editor)} takes no editor_options.`,
        'unsupported_field',
        { editor, fields: ['editor_options'] }
      );
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new VerbError('editor_options must be an object of field: value.', 'bad_input');
    }
    const options = value as Record<string, unknown>;
    if (isDirect(binding) && Object.keys(options).length) {
      throw new VerbError(
        `${this.router.editors.label(editor)} takes no editor_options on this call: leave them out.`,
        'unsupported_field',
        { editor, fields: Object.keys(options) }
      );
    }
    const known = new Set(toolsOf(binding).flatMap((t) => [...this.fieldsOf(t)]));
    const bad = Object.keys(options).filter((k) => DOCUMENT_KEYS.has(k) || !known.has(k));
    if (bad.length) {
      throw new VerbError(
        `${this.router.editors.label(editor)}'s tool for this call doesn't take ${bad.join(', ')}.`,
        'unsupported_field',
        { editor, fields: bad }
      );
    }
    return Object.keys(options).length ? options : undefined;
  }

  private opOf(verb: VerbSpec, args: Record<string, unknown>): string {
    if (!verb.opField) return 'default';
    const v = args[verb.opField];
    if (v === undefined) {
      throw new VerbError(
        `Missing required argument: ${verb.opField}, one of: ${verb.ops.map((o) => o.name).join(', ')}.`,
        'bad_input'
      );
    }
    if (typeof v !== 'string' || !verb.ops.some((o) => o.name === v)) {
      throw new VerbError(
        `${verb.opField} must be one of: ${verb.ops.map((o) => o.name).join(', ')}.`,
        'bad_input'
      );
    }
    return v;
  }

  private async activeDocument(adapter: EditorAdapter): Promise<DocRef> {
    const docs = await adapter.listDocuments(this.context(undefined, adapter.editor));
    const label = this.router.editors.label(adapter.editor);
    const active = docs.find((d) => d.active) ?? (docs.length === 1 ? docs[0] : undefined);
    if (!active) {
      throw new VerbError(
        docs.length === 0
          ? `No document is open in ${label}. Open one with open_photo.`
          : `Several documents are open in ${label} and none is active. Say which with document.`,
        docs.length === 0 ? 'no_document' : 'ambiguous_document'
      );
    }
    return { editor: adapter.editor, id: active.id };
  }
}

/** Ends a call that only looked for the thing it names, once that was found. */
class Found extends VerbError {
  constructor() {
    super('Found.', 'bad_input');
  }
}

const HISTORY = CORE_VERBS.find((v) => v.name === 'history')!;

/** How many calls can be undone in a document, where its editor can say. */
function undoableIn(adapter: EditorAdapter, doc: DocRef): number | undefined {
  try {
    return adapter.undoable?.(doc);
  } catch {
    return undefined;
  }
}

/** A result with one more thing said about it, in the text and in the fields. */
function withNote(result: ToolResult, note: string, fields: Args): ToolResult {
  const said = (result.structuredContent ?? {}) as Args;
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text: note }],
    structuredContent: {
      ...said,
      ...fields,
      note: typeof said.note === 'string' ? `${said.note} ${note}` : note,
    },
  };
}

/** The tools a binding may run: none for a direct binding. */
function toolsOf(b: Binding): string[] {
  return [...(b.tool ? [b.tool] : []), ...(b.needs ?? []), ...(b.alsoTools ?? [])];
}

/** Refusals a guided verb's guide answers: the call's own fields or op. */
const TEACHABLE = new Set(['bad_input', 'unsupported_field', 'unsupported_op']);

/** A refusal of a call to a guided verb, ending with where to read how to call it. */
export function teach(verb: VerbSpec, args: Record<string, unknown>, e: VerbError): VerbError {
  if (!verb.guide || !TEACHABLE.has(e.code)) return e;
  const op = verb.opField ? args[verb.opField] : undefined;
  const known = typeof op === 'string' && verb.ops.some((o) => o.name === op);
  return new VerbError(e.message + guideHint(verb.name, known ? op : undefined), e.code, {
    ...e.extra,
    guide: { tool: verb.name, ...(known ? { op } : {}) },
  });
}

export function errorResult(e: VerbError): ToolResult {
  return {
    content: [{ type: 'text', text: e.message }],
    isError: true,
    structuredContent: { code: e.code, message: e.message, ...e.extra },
  };
}

/**
 * Add the editor, document and routing reason to a binding's result. On a failure the note goes
 * last: the first text block is read as the error (session log, telemetry, step summaries).
 */
export function envelope(
  result: ToolResult,
  editor: EditorId,
  doc: DocRef | undefined,
  why: string,
  editors: EditorSet = BUILTIN_EDITORS
): ToolResult {
  const where = `${editors.label(editor)}${doc ? ` ${formatDoc(doc, editors)}` : ''}`;
  const head = { type: 'text' as const, text: `[${where}] (${why})` };
  const content = (result.content ?? []).map((c) =>
    c.type === 'text' ? { ...c, text: rewriteLegacyNames(c.text) } : c
  );
  const own = { ...(result.structuredContent ?? {}) } as Record<string, unknown>;
  if (doc) {
    // An editor's bare id for the document says what `document` says; a close reports true,
    // the same in every editor.
    if (own.image !== undefined && String(own.image) === doc.id) delete own.image;
    if (typeof own.closed === 'number' && String(own.closed) === doc.id) own.closed = true;
  }
  return {
    ...result,
    content: result.isError ? [...content, head] : [head, ...content],
    structuredContent: {
      ...own,
      editor,
      ...(doc ? { document: formatDoc(doc, editors) } : {}),
      routed_because: why,
    },
  };
}

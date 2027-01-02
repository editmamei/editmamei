/**
 * The verbs module: registers the verb surface beside (or instead of) the per-editor tools.
 *
 * The verbs are the default surface: tools/list shows the verbs and the raw escape hatches only,
 * and a top-level call to an old name is refused with the verb to call. The per-editor tools stay
 * registered underneath, because the adapters run them. In a development build only,
 * `EDITMAMEI_SURFACE` picks another surface:
 *   verbs  (default) as above;
 *   tools  only the per-editor tools;
 *   both   the verbs as well, for side-by-side testing.
 */
import { EDITION } from '../edition.js';
import type { ToolDefinition, ToolResult, ToolSpec } from '../core/tool-registry.js';
import { isToolAllowedInEdition } from '../core/tool-tiers.js';
import { isOpAllowedInEdition } from '../core/op-tiers.js';
import { KERNEL_ABI, type EditmameiModule, type HostApi } from '../kernel/host-api.js';
import { photoshopAdapter } from './adapters/photoshop.js';
import { gimpAdapter } from './adapters/gimp.js';
import { photocraftAdapter } from './adapters/photocraft.js';
import {
  CORE_VERBS,
  ESCAPE_HATCHES,
  FAMILIES,
  GENERATED,
  HOST_ONLY,
  TOOL_FAMILIES,
} from './catalog.js';
import type { OpImpl, OpRegistry, RegisteredProvider } from './providers.js';
import { documentFieldFor, editorFieldFor, formatDoc } from './documents.js';
import { EditorSet, isBuiltinEditor } from './editors.js';
import { VerbEngine, errorResult } from './engine.js';
import { orGeneralPlan } from './general-plan.js';
import { plansDesign } from './pro-schemas.js';
import { planEdit } from './plan/plan-edit.js';
import { buildGenerated } from './generate.js';
import {
  renderGuide,
  renderToolGuide,
  searchGuides,
  servedProperties,
  type PlainTool,
} from './guide.js';
import { listsOpFields, opsTaking } from './define.js';
import { leanTool, namesIn, toolWithoutNames } from './lean.js';
import { withNeeds } from './needs-line.js';
import { canReplace, REPLACE_LAST, replaceLastField, REPLACING } from './correct/last.js';
import { withoutMentions, withoutUnsupported, withRuled } from './limits.js';
import { rulesEditor } from './correct/index.js';
import { TARGET_FIELDS } from './correct/target.js';
import { withNativeOps } from './native.js';
import { normalizeCall } from './check-args.js';
import { runSteps, type StepsTeam } from './steps.js';
import { defaultEditorSetting } from './router.js';
import { rawDevelopersHere } from './raw-develop.js';
import { remoteDocuments } from '../core/remote-documents.js';
import { hasPlaceMarks, resolvePlaces, type Place, type SurfaceText } from './places.js';
import { DEVELOPER_LABEL, type RawDeveloperId } from '../raw/developers.js';
import { DEFAULT_SCRIPT_TIMEOUT_MS, TOOL_TIMEOUT_BUDGETS_MS } from '../utils/operation-timeouts.js';
import {
  VerbError,
  type AdapterBindings,
  type Binding,
  type BuiltinEditorId,
  type EditorAdapter,
  type EditorId,
  type VerbSpec,
  isDirect,
  scopeOf,
} from './types.js';

export type SurfaceMode = 'tools' | 'both' | 'verbs';

export function surfaceModeFromEnv(
  env: Record<string, string | undefined> = process.env
): SurfaceMode {
  if (EDITION !== 'dev') return 'verbs';
  const v = env.EDITMAMEI_SURFACE?.trim().toLowerCase();
  return v === 'both' || v === 'tools' ? v : 'verbs';
}

/** Extra fields for the editor's own tool, on any verb the engine runs through a binding. */
const editorOptionsField = {
  type: 'object',
  description:
    "Rarely needed: fields of the editor's own tool that no field here gives. Each is checked, and one that didn't apply is reported.",
} as const;

/** How long status and inspect what=documents wait for one editor's document list. */
const LIST_TIMEOUT_MS = 8000;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** How each editor works under the verbs, where that differs from what a person expects. */
export const EDITOR_NOTES: Partial<Record<EditorId, string[]>> = {
  gimp: [
    'Adjustments and effects are live filters on the layer they were added to, not separate layers.',
    'There is no step-by-step undo: history checkpoint before a risky step, and restore to go back.',
    'Filters stay editable only in a saved .xcf; any other format bakes them in.',
  ],
};

/** What status reports for one connected editor, from its own ping. */
export interface EditorDetail {
  version: string | null;
  degraded: string[];
  update_available: unknown;
  /** The update notice to relay to the person, when this ping was the one that carried it. */
  update_notice?: string;
  adobe_credit_tools_off?: string;
  notes: string[];
  starting?: boolean;
  /** Set when its ping says that the editor did not answer. */
  connected?: false;
  /** Photoshop has to be started again: what to tell the person. */
  restart_photoshop?: string;
  /** Whether the editor's session is new (cold), running (warm) or started again (restarted), when its ping says. */
  session_state?: 'cold' | 'warm' | 'restarted';
  /** Set when the editor was not asked, because asking would start it: not on this computer, or closed. */
  not_running?: 'absent' | 'closed';
}

const SESSION_STATES: ReadonlySet<unknown> = new Set(['cold', 'warm', 'restarted']);

/**
 * Read an editor's ping result into what status reports. An editor derived from another (`base`)
 * works the way that one does, so it takes the base's notes unless it has its own.
 */
export function editorDetail(
  editor: EditorId,
  ping: ToolResult | undefined,
  base?: EditorId
): EditorDetail {
  const s = (ping?.structuredContent ?? {}) as Record<string, unknown>;
  const text = (ping?.content ?? [])
    .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
    .join(' ');
  const version = s.version ?? s.gimp_version ?? null;
  const at = text.indexOf('IMPORTANT');
  const notice = s.notify_user === true ? (at >= 0 ? text.slice(at) : text).trim() : '';
  return {
    version: typeof version === 'string' ? version : null,
    degraded: Array.isArray(s.degraded) ? s.degraded.map(String) : [],
    update_available: s.update_available ?? null,
    ...(notice ? { update_notice: notice } : {}),
    ...(s.starting === true
      ? { starting: true }
      : s.connected === false
        ? { connected: false as const }
        : {}),
    ...(typeof s.restart_photoshop === 'string' ? { restart_photoshop: s.restart_photoshop } : {}),
    ...(SESSION_STATES.has(s.session_state)
      ? { session_state: s.session_state as EditorDetail['session_state'] }
      : {}),
    notes: EDITOR_NOTES[editor] ?? (base !== undefined ? EDITOR_NOTES[base] : undefined) ?? [],
  };
}

/** The names tools/list shows on the verbs surface besides the verbs. */
export const VERBS_SURFACE_EXTRAS: ReadonlySet<string> = new Set(ESCAPE_HATCHES);

export interface VerbsModuleOptions {
  /** A registered tool's spec, for generated verbs' schemas. */
  spec(name: string): ToolSpec | undefined;
  adapters?: readonly EditorAdapter[];
  /** Ops modules supply (kernel ABI 3). */
  ops?: OpRegistry;
  /** See VerbEngineDeps.onScriptWork. */
  onScriptWork?(editor: EditorId): void;
  /** See VerbEngineDeps.missing. */
  missing?(editor: EditorId): boolean;
  /** See VerbEngineDeps.lookedForEditors. */
  lookedForEditors?(): Promise<void>;
  /** Why an editor that runs got no answer, and what to tell the person, where that is known. Never rejects. */
  whySilent?(editor: EditorId): Promise<string | undefined>;
  /** See VerbEngineDeps.previewsAllowed. */
  previewsAllowed?(): boolean;
  /** See VerbEngineDeps.strictCritic. */
  strictCritic?(): boolean;
  /** The team settings the loaded modules follow, for status. */
  teamSettingsFollowed?(): string[];
  /** See StepsDeps.team. */
  stepsTeam?(): StepsTeam;
  /** A tool tools/list shows that isn't a verb, so tool_guide can answer for it. */
  served?(name: string): PlainTool | undefined;
  /**
   * run_steps names this instance's verbs only: old names are refused with the verb to use, and
   * the tools registered underneath can't be reached through a step. Desktop leaves it off.
   */
  stepsServedOnly?: boolean;
  /** Verbs this host never runs as a step (with stepsServedOnly: its own unbilled or nesting ones). */
  stepsRefused?: readonly string[];
  /** See VerbEngineDeps.sessionKey: the conversation the current call belongs to. */
  sessionKey?(): string | undefined;
}

export interface VerbsModule extends EditmameiModule {
  /** Register generated verbs whose tools appeared since (a Pro module that loaded later). */
  refresh(): void;
  /** Every verb registered so far. */
  readonly registered: ReadonlySet<string>;
  engine(): VerbEngine | undefined;
  /** Where a call to a registered verb would go (VerbEngine.target); undefined for any other name. */
  target(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ editor: EditorId; document?: string } | undefined>;
  /** Count a document's history around a whole call (VerbEngine.openSpan). */
  historySpan(document: string): Promise<(() => Promise<void>) | undefined>;
  /** Whether `editor` runs `verb` (its `op`, or any op when none is named) here (Router.available). */
  available(editor: string, verb: string, op?: string): boolean;
  /** What a document's checklist asks for (VerbEngine.askedChecks). */
  askedChecks(document: string): readonly string[];
}

/** The raw developers status lists; a failed look at this machine lists none rather than failing. */
function rawDevelopersListed(photoshop: boolean): RawDeveloperId[] {
  try {
    return rawDevelopersHere(photoshop);
  } catch {
    return [];
  }
}

/**
 * A verb's time budget: the longest any of its ops may take, across editors and host ops. An op
 * takes as long as the slowest tool it runs, or its own `budgetMs` when that is longer. Undefined
 * when nothing beats the default, so the verb gets the default script budget. Nested tool calls
 * still stop at their own budget; this only keeps the verb from cutting them short.
 */
export function verbBudgetMs(
  adapters: readonly EditorAdapter[],
  hostOps: Record<string, { budgetMs?: number }> | undefined,
  verb: string
): number | undefined {
  let longest = DEFAULT_SCRIPT_TIMEOUT_MS;
  const consider = (ms: number | undefined) => {
    if (ms !== undefined && ms > longest) longest = ms;
  };
  for (const a of adapters) {
    for (const b of Object.values(a.bindings[verb] ?? {})) {
      if (!b) continue;
      consider(b.budgetMs);
      for (const t of [b.tool ?? '', ...(b.needs ?? []), ...(b.alsoTools ?? [])]) {
        if (Object.hasOwn(TOOL_TIMEOUT_BUDGETS_MS, t)) consider(TOOL_TIMEOUT_BUDGETS_MS[t]);
      }
    }
  }
  for (const impl of Object.values(hostOps ?? {})) consider(impl.budgetMs);
  return longest > DEFAULT_SCRIPT_TIMEOUT_MS ? longest : undefined;
}

function cloneBindings(bindings: AdapterBindings): AdapterBindings {
  return Object.fromEntries(Object.entries(bindings).map(([v, ops]) => [v, { ...ops }]));
}

/** Each adapter's own bindings, plus the generated verbs' bindings merged in at registration. */
function cloneAdapters(adapters: readonly EditorAdapter[]): EditorAdapter[] {
  return adapters.map((a) => ({ ...a, bindings: cloneBindings(a.bindings) }));
}

const BUILTIN_ADAPTERS: Readonly<Record<BuiltinEditorId, EditorAdapter>> = {
  photoshop: photoshopAdapter,
  gimp: gimpAdapter,
  photocraft: photocraftAdapter,
};

/** An editor built from another's bindings (EditorAdapter.derive), recomputed after every merge. */
interface Derived {
  adapter: EditorAdapter;
  from: BuiltinEditorId;
  /** Its own ops: the adapter's bindings and what providers supply for it. */
  own: AdapterBindings;
  replace: AdapterBindings;
  /** Whole verbs left out, and single ops as `verb op`. */
  omitVerbs: Set<string>;
  omitOps: Set<string>;
}

/** Whether this edition may run a binding: a direct one by its op tier, others by their tool's. */
function allowed(editor: EditorId, verb: string, op: string, b: Binding): boolean {
  if (b.provided === true) return true;
  if (isDirect(b)) return isOpAllowedInEdition(verb, op, editor, EDITION);
  return isToolAllowedInEdition(b.tool!, EDITION);
}

export function createVerbsModule(opts: VerbsModuleOptions): VerbsModule {
  const adapters = cloneAdapters(
    opts.adapters ?? [photoshopAdapter, gimpAdapter, photocraftAdapter]
  );
  /** This instance's editors: what the `editor` enum, document ids and status name. */
  const editorSet = EditorSet.of(adapters);
  /**
   * Editors derived from a built-in one. When that built-in isn't in this instance's list, its
   * bindings are merged into a copy kept here only, which the router never sees.
   */
  const derived: Derived[] = [];
  const hiddenBases: EditorAdapter[] = [];
  for (const a of adapters) {
    if (!a.derive) continue;
    const from = a.derive.from;
    if (!isBuiltinEditor(from))
      throw new Error(`editor '${a.editor}' derives from unknown editor '${from}'`);
    if (!adapters.some((x) => x.editor === from) && !hiddenBases.some((x) => x.editor === from)) {
      hiddenBases.push(...cloneAdapters([BUILTIN_ADAPTERS[from]]));
    }
    a.documentNames ??= BUILTIN_ADAPTERS[from].documentNames;
    const omit = a.derive.omit ?? [];
    derived.push({
      adapter: a,
      from,
      own: cloneBindings(a.bindings),
      replace: cloneBindings(a.derive.replace ?? {}),
      omitVerbs: new Set(omit.filter((o) => !o.includes(' '))),
      omitOps: new Set(omit.filter((o) => o.includes(' '))),
    });
  }

  /** The adapters an editor's merged bindings go into: its own, or the hidden base copy. */
  const mergeTargets = (editor: EditorId): EditorAdapter[] =>
    [...adapters, ...hiddenBases].filter(
      (x) => x.editor === editor && !derived.some((d) => d.adapter === x)
    );

  /** One verb's bindings in each derived editor: base less omissions, then its own, then replacements. */
  function rederive(verb: string): void {
    for (const d of derived) {
      const base = [...adapters, ...hiddenBases].find((x) => x.editor === d.from);
      const ops: Partial<Record<string, Binding>> = {};
      if (!d.omitVerbs.has(verb)) {
        for (const [op, b] of Object.entries(base?.bindings[verb] ?? {})) {
          if (b && !d.omitOps.has(`${verb} ${op}`)) ops[op] = b;
        }
      }
      Object.assign(ops, d.own[verb] ?? {}, d.replace[verb] ?? {});
      if (Object.keys(ops).length) d.adapter.bindings[verb] = ops;
      else delete d.adapter.bindings[verb];
    }
  }

  function rederiveAll(): void {
    const names = new Set<string>();
    for (const d of derived) {
      const base = [...adapters, ...hiddenBases].find((x) => x.editor === d.from);
      for (const v of [
        ...Object.keys(base?.bindings ?? {}),
        ...Object.keys(d.own),
        ...Object.keys(d.replace),
      ]) {
        names.add(v);
      }
    }
    for (const v of names) rederive(v);
  }

  /**
   * Fail closed: every replacement and omission must name a verb this engine defines and, for an
   * op, one that verb declares, so a misspelled one never leaves the base's binding in place.
   */
  function checkDerivations(): void {
    const declared = (verb: string): Set<string> | undefined => {
      const v = verbs.get(verb) ?? hidden.find((h) => h.name === verb);
      if (v) return new Set(v.ops.map((o) => o.name));
      return HOST_ONLY.some((h) => h.name === verb) ? undefined : new Set<string>();
    };
    for (const d of derived) {
      const named: [string, string | undefined][] = [
        ...Object.entries(d.replace).flatMap(([v, ops]) =>
          Object.keys(ops ?? {}).map((o) => [v, o] as [string, string])
        ),
        ...[...d.omitVerbs].map((v) => [v, undefined] as [string, undefined]),
        ...[...d.omitOps].map((vo) => vo.split(' ') as [string, string]),
      ];
      for (const [verb, op] of named) {
        const ops = declared(verb);
        if (ops === undefined) continue; // a host-only verb: its ops are the provider's own
        if (ops.size === 0) {
          throw new Error(
            `editor '${d.adapter.editor}': ${verb} is not a verb this engine defines`
          );
        }
        if (op !== undefined && !ops.has(op)) {
          throw new Error(`editor '${d.adapter.editor}': ${verb} has no op '${op}'`);
        }
      }
    }
  }

  const registered = new Set<string>();
  const verbs = new Map<string, VerbSpec>();
  /** The registered tool spec of each verb, kept to update its op list in place. */
  const specs = new Map<string, ToolSpec>();
  /** Each spec's own words, before `settle` took out what this surface lacks. */
  const worded = new Map<string, Pick<ToolSpec, 'description' | 'inputSchema'>>();
  /** A host-only verb's `_meta` from its first provider (an MCP Apps panel's address). */
  const hostMeta = new Map<string, Record<string, unknown>>();
  /** Host ops (no editor) modules supplied, by verb then op. */
  const hostOps = new Map<string, Record<string, OpImpl>>();
  /** Built-in verbs left out at register time because nothing offered them: tried on refresh. */
  let hidden: VerbSpec[] = [];
  /** Providers for engine verbs not registered yet (their tools load later): tried on refresh. */
  let pending: RegisteredProvider[] = [];
  let host: HostApi | undefined;
  let engine: VerbEngine | undefined;

  const has = (name: string) => host?.hasTool?.(name) ?? false;

  /**
   * Whether some editor declares a binding for (verb, op) that this edition may run, or whose
   * tool a loaded module registered.
   */
  const opOffered = (verb: string, op: string) =>
    adapters.some((a) => {
      const b = a.bindings[verb]?.[op];
      return b !== undefined && (allowed(a.editor, verb, op, b) || has(b.tool ?? ''));
    }) || hostOps.get(verb)?.[op] !== undefined;

  /** A verb whose every op is one no editor here may run, and none is tiered pro. */
  const offeredNowhere = (verb: VerbSpec) =>
    verb.ops.length > 0 && verb.ops.every((o) => o.tier !== 'pro' && !opOffered(verb.name, o.name));

  /**
   * How this host's surface reads (places.ts): the spec text marked for the places its editors
   * run in, and a base editor it took bindings from without loading named as the editor that did.
   */
  const surface: SurfaceText = {
    places: new Set<Place>(editorSet.ids.map((id) => editorSet.get(id)!.place)),
    renames: derived
      .filter(
        (d) =>
          !adapters.some((a) => a.editor === d.from) &&
          derived.filter((x) => x.from === d.from).length === 1
      )
      .map((d) => [editorSet.label(d.from), editorSet.label(d.adapter.editor)] as const),
  };
  const marked = new WeakMap<VerbSpec, boolean>();

  const editorsHere = (): EditorAdapter[] =>
    adapters.filter((a) => (a.present ? a.present() : has(a.presenceTool)));

  /** Whether an editor can select a thing by what it is, which naming one in a call needs. */
  const findsThings = (a: EditorAdapter): boolean =>
    ['subject', 'named_object', 'sky'].some((op) => {
      const b = a.bindings.select?.[op];
      return b !== undefined && (allowed(a.editor, 'select', op, b) || has(b.tool ?? ''));
    });

  const replaces = (verb: VerbSpec): boolean =>
    REPLACING.has(verb.name) && editorsHere().some(canReplace);

  /**
   * The verb as this edition serves it. An op no editor here may run, and that is not tiered
   * pro, is left out: its description line, its guide section and the fields only it takes.
   * Text marked for a place none of this host's editors run in is left out too, and so is a field
   * or value that none of the editors that are here can do (limits.ts).
   */
  function served(verb: VerbSpec): VerbSpec {
    let marks = marked.get(verb);
    if (marks === undefined) marked.set(verb, (marks = hasPlaceMarks(verb)));
    const trimmed = withoutUnsupported(withoutUnoffered(verb), (op) =>
      editorsHere().flatMap((a) => {
        const b = a.bindings[verb.name]?.[op];
        if (!b || !(allowed(a.editor, verb.name, op, b) || has(b.tool ?? ''))) return [];
        const ruled = withRuled(b, verb.name, op, rulesEditor(a, verb.name, op));
        if (findsThings(a)) return [ruled];
        return [
          {
            ...ruled,
            unsupportedFields: [...(ruled.unsupportedFields ?? []), ...TARGET_FIELDS],
          },
        ];
      })
    );
    return marks || surface.renames!.length
      ? withoutEmptied(resolvePlaces(trimmed, surface))
      : trimmed;
  }

  /** A field whose whole description was for another place isn't this surface's to offer. */
  function withoutEmptied(verb: VerbSpec): VerbSpec {
    const props = verb.input.properties ?? {};
    // Emptied: nothing left, or only the ops it is for ("open_raw: ").
    const gone = Object.keys(props).filter((k) => {
      const d = (props[k] as { description?: unknown }).description;
      return typeof d === 'string' && /^([a-z_]+(, [a-z_]+)*: ?)?$/.test(d.trim());
    });
    if (gone.length === 0) return verb;
    const keep = (names: readonly string[] | undefined) =>
      names && names.filter((n) => !gone.includes(n));
    const properties = Object.fromEntries(Object.entries(props).filter(([k]) => !gone.includes(k)));
    const ops = verb.ops.map((o) => ({
      ...o,
      ...(o.fields ? { fields: keep(o.fields) } : {}),
      ...(o.requires ? { requires: keep(o.requires) } : {}),
      ...(o.example
        ? {
            example: Object.fromEntries(
              Object.entries(o.example).filter(([k]) => !gone.includes(k))
            ),
          }
        : {}),
    }));
    const required = keep(verb.input.required);
    return {
      ...verb,
      ops,
      input: { ...verb.input, properties, ...(required ? { required } : {}) },
    };
  }

  function withoutUnoffered(verb: VerbSpec): VerbSpec {
    if (!verb.opField) return verb;
    const gone = verb.ops
      .filter((o) => o.tier !== 'pro' && !opOffered(verb.name, o.name))
      .map((o) => o.name);
    if (gone.length === 0 || gone.length === verb.ops.length) return verb;
    const ops = verb.ops.filter((o) => !gone.includes(o.name));
    const properties: Record<string, unknown> = { ...(verb.input.properties ?? {}) };
    for (const [field, value] of Object.entries(properties)) {
      if (field === verb.opField || !listsOpFields(verb)) continue;
      const users = opsTaking(verb, field).map((o) => o.name);
      const keep = users.filter((u) => !gone.includes(u));
      if (keep.length === users.length) continue;
      if (keep.length === 0) {
        delete properties[field];
        continue;
      }
      const p = value as Record<string, unknown>;
      const prefix = `${users.join(', ')}: `;
      const desc = typeof p.description === 'string' ? p.description : '';
      if (desc.startsWith(prefix)) {
        const rest = desc.slice(prefix.length);
        properties[field] = {
          ...p,
          description: keep.length === ops.length ? rest : `${keep.join(', ')}: ${rest}`,
        };
      }
    }
    const instead = verb.ops.flatMap((o) =>
      gone.includes(o.name) && o.instead ? [o.instead] : []
    );
    const opList = `${verb.opField}: `;
    const description = verb.description
      .split('\n')
      .filter((l) => !gone.some((g) => l.startsWith(`- ${g}: `) || l.startsWith(`- ${g} (`)))
      .map((l) =>
        l.startsWith(opList) && l.endsWith('.')
          ? `${opList}${l
              .slice(opList.length, -1)
              .split(', ')
              .filter((n) => !gone.includes(n))
              .join(', ')}.`
          : l
      )
      .map((l, i) => (i === 0 ? [l, ...instead].join(' ') : l))
      .map((l) => {
        // The example of an op that is left out gives way to that of one that isn't.
        const shows = verb.ops.find((o) => l === `Example: ${JSON.stringify(o.example)}`);
        const next = shows && gone.includes(shows.name) && ops.find((o) => o.example);
        return next ? `Example: ${JSON.stringify(next.example)}` : l;
      })
      .join('\n');
    // The tools behind the ops left out aren't old names anyone used here.
    const hidden = new Set(
      adapters.flatMap((a) => gone.map((g) => a.bindings[verb.name]?.[g]?.tool ?? ''))
    );
    const replaces = verb.replaces.filter((t) => !hidden.has(t));
    const kept = withoutMentions(verb, {
      ...verb,
      ops,
      description,
      replaces,
      input: { ...verb.input, properties },
    });
    return ops.length === 1 && ops[0]!.name === verb.defaultOp ? withoutOpField(kept) : kept;
  }

  /** A verb left with the one op a call without an op means: there is nothing to choose. */
  function withoutOpField(verb: VerbSpec): VerbSpec {
    const field = verb.opField!;
    const [op] = verb.ops;
    const { [field]: _, ...properties } = verb.input.properties ?? {};
    const { [field]: __, ...example } = op!.example ?? {};
    const shown = (e: Record<string, unknown>) => `Example: ${JSON.stringify(e)}`;
    return {
      ...verb,
      opField: undefined,
      ops: [{ ...op!, ...(op!.example ? { example } : {}) }],
      description: verb.description
        .replace(`\n${field}:\n- ${op!.name}: `, ' ')
        .replace(shown(op!.example ?? {}), shown(example)),
      input: {
        ...verb.input,
        properties,
        required: [
          ...new Set([
            ...(verb.input.required ?? []).filter((r) => r !== field),
            ...(op!.requires ?? []),
          ]),
        ],
      },
    };
  }

  function toolSpec(whole: VerbSpec): ToolSpec {
    const verb = served(whole);
    const properties: Record<string, unknown> = servedProperties(verb, {
      ...(verb.input.properties ?? {}),
    });
    const offered = verb.ops.map((o) => o.name).filter((op) => opOffered(verb.name, op));
    if (verb.opField && properties[verb.opField]) {
      const p = properties[verb.opField] as Record<string, unknown>;
      if (verb.name !== 'inspect' || offered.length) {
        properties[verb.opField] = {
          ...p,
          enum:
            verb.name === 'inspect'
              ? ['documents', ...offered.filter((o) => o !== 'documents')]
              : // A verb whose ops are all Pro's, with no module supplying any yet: list them, so the
                // schema reads the same with or without Pro and a call is refused with needs_pro.
                offered.length
                ? offered
                : verb.ops.map((o) => o.name),
        };
      }
    }
    const scopes = new Set(verb.ops.map((o) => o.scope ?? verb.scope));
    const here = editorsHere().map((a) => a.editor);
    if (scopes.has('document')) {
      const field = documentFieldFor(editorSet, !!opts.sessionKey, here);
      const blank = verb.ops.flatMap((o) => o.startsBlank?.said ?? []);
      properties.document = {
        ...field,
        description: [field.description, ...blank].join(' '),
      };
    }
    // With one editor here there is none to pick. A call that names it is still taken.
    if (here.length !== 1 && [...scopes].some((sc) => sc !== 'document'))
      properties.editor = editorFieldFor(editorSet);
    if (replaces(verb)) {
      properties[REPLACE_LAST] = replaceLastField(verb.name);
    }
    // A host's own editor takes the verb's fields only, never the fields of the tool underneath.
    if (verb.name !== 'status' && verb.name !== 'run_steps' && editorSet.builtinOnly) {
      properties.editor_options = editorOptionsField;
    }
    return leanTool({
      name: verb.name,
      title: verb.title,
      description: withNeeds(verb, offered),
      inputSchema: { ...verb.input, type: 'object', properties },
      // All three hints, always as booleans: directory reviews refuse a tool that leaves one out.
      annotations: {
        title: verb.title,
        readOnlyHint: verb.readOnly === true,
        destructiveHint: verb.readOnly !== true && verb.destructive !== false,
        openWorldHint:
          verb.openWorld === true ||
          editorSet.all.some((d) => d.openWorld?.includes(verb.name) === true),
      },
      _meta: {
        ...(hostMeta.get(verb.name) ?? {}),
        'editmamei/family': verb.family,
        'editmamei/family_title': FAMILIES[verb.family].title,
      },
    }) as ToolSpec;
  }

  /** `viaEngine`: the handler ends in engine.call, which checks `required` after normalizing. */
  function define(
    verb: VerbSpec,
    handler?: (args: Record<string, unknown>) => Promise<ToolResult>,
    viaEngine = !handler
  ) {
    verbs.set(verb.name, verb);
    const tool = toolSpec(verb);
    specs.set(verb.name, tool);
    worded.set(verb.name, { description: tool.description, inputSchema: tool.inputSchema });
    const def: ToolDefinition = {
      tool,
      handler: handler ?? ((args) => engine!.call(verb, args)),
      ...(viaEngine ? { checksRequiredArgs: true } : {}),
      // Read at each call: a module may add ops (and their budgets) after the verb is defined.
      get budgetMs() {
        // run_steps has no deadline of its own, for the reason ps_sequence has none (see its
        // TOOL_TIMEOUT_BUDGETS_MS entry): a nested call's deadline is capped at the outer call's
        // remaining time, so any finite number here would become the ceiling on every step.
        // runSteps stops starting steps after SEQUENCE_OVERALL_TIMEOUT_MS instead. Safe because it
        // runs no script of its own: every step goes through invokeTool with its own budget.
        if (verb.name === 'run_steps') return Number.POSITIVE_INFINITY;
        return verbBudgetMs(adapters, hostOps.get(verb.name), verb.name);
      },
    };
    host!.registerTools([def]);
    registered.add(verb.name);
  }

  /** What a step of run_steps acts on (steps.ts); an op it doesn't name counts as the verb's own scope. */
  const stepScope = (
    name: string,
    args: Record<string, unknown>
  ): VerbSpec['scope'] | undefined => {
    const verb = verbs.get(name);
    return verb && scopeOf(verb, verb.opField ? String(args[verb.opField]) : 'default');
  };

  // ── engine-level verbs ────────────────────────────────────────────────────

  /** tool_guide: one verb's guide in full, or the verbs and ops a query points at. */
  /** The verb with the field that every one of its ops takes from the engine itself. */
  const guided = (verb: VerbSpec): VerbSpec =>
    replaces(verb)
      ? {
          ...verb,
          common: [...(verb.common ?? []), REPLACE_LAST],
          input: {
            ...verb.input,
            properties: { ...verb.input.properties, [REPLACE_LAST]: replaceLastField(verb.name) },
          },
        }
      : verb;

  async function toolGuide(args: Record<string, unknown>): Promise<ToolResult> {
    const editorsFor = (verb: string, op: string) =>
      adapters
        .filter((a) => {
          const b = a.bindings[verb]?.[op];
          return b !== undefined && allowed(a.editor, verb, op, b);
        })
        .map((a) => a.editor);
    const refuse = (message: string, code = 'bad_input') =>
      errorResult(new VerbError(message, code as VerbError['code']));
    if (typeof args.tool === 'string') {
      const found = verbs.get(args.tool);
      const verb = found && guided(served(found));
      const plain = found ? undefined : opts.served?.(args.tool);
      if (plain) {
        if (typeof args.op === 'string') return refuse(`${plain.name} has no ops.`);
        const g = renderToolGuide(plain);
        return { content: [{ type: 'text', text: g.text }], structuredContent: g.structured };
      }
      if (!verb) {
        const near = searchGuides(verbs.values(), args.tool, {
          oldNames: editorSet.builtinOnly,
        }).map((m) => m.tool);
        return refuse(
          `There is no tool named ${args.tool}.${near.length ? ` Did you mean ${near.slice(0, 3).join(', ')}?` : ''}`
        );
      }
      const op = typeof args.op === 'string' ? args.op : undefined;
      if (op && !verb.ops.some((o) => o.name === op)) {
        return refuse(
          `${verb.name} has no ${verb.opField ?? 'op'} ${op}. It has: ${verb.ops.map((o) => o.name).join(', ')}.`
        );
      }
      const hidden = new Set(found!.replaces.filter((t) => !verb.replaces.includes(t)));
      const g = renderGuide(
        verb,
        {
          editorsFor,
          hidden,
          oldNames: editorSet.builtinOnly,
          label: (e) => editorSet.label(e),
        },
        op
      );
      return { content: [{ type: 'text', text: g.text }], structuredContent: g.structured };
    }
    if (typeof args.query === 'string' && args.query.trim()) {
      const matches = searchGuides([...verbs.values()].map(served), args.query, {
        oldNames: editorSet.builtinOnly,
      });
      const text = matches.length
        ? matches.map((m) => `- ${m.tool}${m.op ? ` op ${m.op}` : ''}: ${m.why}`).join('\n') +
          '\nThen: tool_guide tool=<name> for how to call it.'
        : `Nothing matches "${args.query}". tool_guide with no fields lists every tool.`;
      return { content: [{ type: 'text', text }], structuredContent: { matches } };
    }
    return toolsByFamily();
  }

  /** Every tool here by name, in its family. */
  function toolsByFamily(): ToolResult {
    const families = Object.values(FAMILIES)
      .map((f) => ({
        family: f.id,
        title: f.title,
        tools: [
          ...[...verbs.values()].filter((v) => v.family === f.id).map((v) => v.name),
          ...Object.keys(TOOL_FAMILIES).filter(
            (name) => TOOL_FAMILIES[name] === f.id && opts.served?.(name) !== undefined
          ),
        ],
      }))
      .filter((f) => f.tools.length);
    const text =
      families.map((f) => `${f.title}: ${f.tools.join(', ')}`).join('\n') +
      '\nThen: tool_guide tool=<name> for how to call it.';
    return { content: [{ type: 'text', text }], structuredContent: { families } };
  }

  async function documentsEverywhere(): Promise<ToolResult> {
    const out: {
      document: string;
      editor: EditorId;
      name: string;
      active: boolean;
      unsaved?: boolean;
    }[] = [];
    const notes: string[] = [];
    // Every editor at once, each time-boxed: one that is still starting (GIMP's first launch)
    // must not hold up the others' answer.
    await engine!.looked();
    const editors = engine!.router.here();
    const lists = await Promise.allSettled(
      editors.map((editor) =>
        withTimeout(
          engine!.router.adapter(editor)!.listDocuments(engine!.context(undefined, editor)),
          LIST_TIMEOUT_MS,
          'did not answer in time (it may still be starting, or be busy or have a dialog open)'
        )
      )
    );
    const why = await Promise.all(
      lists.map((r, i) => (r.status === 'rejected' ? opts.whySilent?.(editors[i]) : undefined))
    );
    lists.forEach((r, i) => {
      const editor = editors[i];
      if (r.status === 'rejected') {
        const e = r.reason;
        const said = why[i] ?? (e instanceof Error ? e.message : String(e));
        notes.push(`${editorSet.label(editor)}: ${said}`);
        return;
      }
      for (const d of r.value) {
        out.push({
          document: formatDoc({ editor, id: d.id }, editorSet),
          editor,
          name: d.name,
          active: d.active,
          ...(d.unsaved === undefined ? {} : { unsaved: d.unsaved }),
        });
      }
    });
    const run = remoteDocuments()?.run;
    const lines = out.map((d) => `${d.document}  ${d.name}${d.active ? ' (active)' : ''}`);
    return {
      content: [
        {
          type: 'text',
          text:
            (out.length ? `${out.length} open:\n${lines.join('\n')}` : 'No documents are open.') +
            (notes.length ? `\nNot reachable: ${notes.join('; ')}` : ''),
        },
      ],
      structuredContent: { documents: out, unreachable: notes, ...(run ? { run } : {}) },
    };
  }

  /** Each connected editor's ping, time-boxed like the document lists. */
  async function editorDetails(
    loaded: EditorId[]
  ): Promise<Partial<Record<EditorId, EditorDetail>>> {
    const ctx = engine!.context();
    const out: Partial<Record<EditorId, EditorDetail>> = {};
    const ask = (tool: string) =>
      withTimeout(ctx.invoke(tool, {}), LIST_TIMEOUT_MS, 'did not answer in time').catch(
        () => undefined
      );
    await Promise.all(
      loaded.map(async (editor) => {
        const adapter = engine!.router.adapter(editor)!;
        const remote = editor === 'photoshop' ? remoteDocuments() : undefined;
        if (remote) {
          const there = await remote.photoshop().then(
            (now) => now.state,
            () => undefined
          );
          if (there !== 'running') {
            const why =
              there === 'closed'
                ? 'It is closed, and starts when a photo is opened.'
                : there === 'absent'
                  ? 'It was not found on this computer.'
                  : 'This computer did not say whether it runs.';
            out[editor] = {
              ...editorDetail(editor, undefined),
              ...(there ? { not_running: there } : {}),
              notes: [why],
            };
            return;
          }
        }
        const ping = adapter.ping
          ? await withTimeout(adapter.ping(), LIST_TIMEOUT_MS, 'did not answer in time').catch(
              () => undefined
            )
          : await ask(adapter.presenceTool);
        const detail = editorDetail(
          editor,
          ping && !ping.isError ? ping : undefined,
          adapter.derive?.from
        );
        if (!ping) {
          const why = await opts.whySilent?.(editor);
          if (why) Object.assign(detail, { connected: false, restart_photoshop: why });
        }
        // Asked after its ping, which looks for the editor again: it may have been installed since.
        if (engine!.router.missing(editor)) {
          detail.not_running = 'absent';
          detail.notes = ['It was not found on this computer.'];
        }
        if (editor === 'photoshop' && ctx.has('ps_list_capabilities')) {
          const caps = await ask('ps_list_capabilities');
          const off = (caps?.structuredContent as { adobe_credit_tools_off?: unknown } | undefined)
            ?.adobe_credit_tools_off;
          if (typeof off === 'string') detail.adobe_credit_tools_off = off;
        }
        out[editor] = detail;
      })
    );
    return out;
  }

  async function status(): Promise<ToolResult> {
    const r = engine!.router;
    const loaded = r.loaded();
    await engine!.looked();
    const asked = r.here();
    const [listed, details] = await Promise.all([documentsEverywhere(), editorDetails(loaded)]);
    const here = r.here();
    // The pings look for the editors again: one found only now has documents to list too.
    const docs = here.some((e) => !asked.includes(e)) ? await documentsEverywhere() : listed;
    const editors = editorSet.ids.map((e) => ({
      editor: e,
      loaded: loaded.includes(e),
      ...(details[e] ?? {}),
    }));
    const label = (e: (typeof editors)[number]) => {
      const state = !e.loaded
        ? 'not connected'
        : e.not_running
          ? e.not_running === 'closed'
            ? 'closed'
            : 'not found'
          : e.starting
            ? 'starting'
            : e.connected === false
              ? 'not answering'
              : `connected${e.version ? ` (${e.version})` : ''}`;
      return `${editorSet.label(e.editor)} ${state}`;
    };
    const extra = editors.flatMap((e) => [
      ...(e.degraded?.length
        ? [`${editorSet.label(e.editor)}: some checks failed (${e.degraded.join(', ')}).`]
        : []),
      ...(e.restart_photoshop ? [e.restart_photoshop] : []),
      ...(e.adobe_credit_tools_off ? [e.adobe_credit_tools_off] : []),
      ...(e.loaded && e.notes?.length
        ? [`${editorSet.label(e.editor)}: ${e.notes.join(' ')}`]
        : []),
    ]);
    const followed = opts.teamSettingsFollowed?.() ?? [];
    // One update notice per server: the first ping carries it.
    const notice = editors.find((e) => e.update_notice)?.update_notice;
    // The machine's raw developers are a built-in editor's: a host's own editor develops its own way.
    const raw = loaded.some(isBuiltinEditor)
      ? rawDevelopersListed(
          loaded.includes('photoshop') && !r.missing('photoshop') && has('ps_develop_raw')
        )
      : [];
    return {
      content: [
        {
          type: 'text',
          text:
            (notice ? `${notice}\n\n` : '') +
            `Editors: ${editors.map(label).join(', ')}.\n` +
            (extra.length ? `${extra.join('\n')}\n` : '') +
            (raw.length
              ? `Raw developers: ${raw.map((d) => DEVELOPER_LABEL[d]).join(', ')} (develop op=open_raw).\n`
              : '') +
            (docs.content?.[0] as { text: string }).text,
        },
      ],
      structuredContent: {
        editors,
        default_editor: defaultEditorSetting() ?? null,
        recent_document: engine!.recentDocument
          ? formatDoc(engine!.recentDocument, editorSet)
          : null,
        documents: (docs.structuredContent as { documents: unknown }).documents,
        unreachable: (docs.structuredContent as { unreachable: string[] }).unreachable,
        raw_developers: raw,
        ...(followed.length ? { team_settings_followed: followed } : {}),
      },
    };
  }

  // ── op providers (kernel ABI 3) ───────────────────────────────────────────

  /** Rebuild a registered verb's op list in place, after a provider added ops. */
  function refreshOps(name: string): void {
    const verb = verbs.get(name);
    const spec = specs.get(name);
    if (!verb || !spec) return;
    const { inputSchema } = toolSpec(verb);
    spec.inputSchema = inputSchema;
    worded.set(name, { description: worded.get(name)?.description, inputSchema });
  }

  /**
   * Once everything here is registered: no tool's words send a caller to a verb or an action that
   * no verb on this surface has. Written from the words each tool came with, so what a module adds
   * later is named again.
   */
  function settle(): void {
    const left = new Set<string>(specs.keys());
    for (const { inputSchema } of worded.values()) namesIn(inputSchema, left);
    const gone = new Set(
      CORE_VERBS.flatMap((v) => [v.name, ...v.ops.map((o) => o.name)]).filter((n) => !left.has(n))
    );
    for (const [name, spec] of specs) {
      const own = worded.get(name)!;
      const said = toolWithoutNames({ name, ...own }, gone);
      spec.description = said.description;
      spec.inputSchema = said.inputSchema as ToolSpec['inputSchema'];
    }
  }

  /** A host-only verb's handler: host ops run here; editor ops go through the verb engine. */
  function hostVerbHandler(verb: VerbSpec) {
    return async (args: Record<string, unknown>): Promise<ToolResult> => {
      const op = verb.opField ? String(args[verb.opField] ?? '') : 'default';
      const impl = hostOps.get(verb.name)?.[op];
      if (!impl) return engine!.call(verb, args);
      try {
        const missing = (impl.needs ?? []).filter((t) => !has(t));
        if (missing.length) {
          throw new VerbError(`${verb.name} isn't available on this host.`, 'not_on_this_host');
        }
        const inner = { ...args };
        delete inner.editor_options;
        return await impl.run(inner, engine!.context());
      } catch (e) {
        if (e instanceof VerbError) return errorResult(e);
        throw e;
      }
    };
  }

  /** Merge one provider's ops. False when its verb isn't registered yet (try again on refresh). */
  function applyProvider(p: RegisteredProvider): boolean {
    const hostOnly = HOST_ONLY.find((h) => h.name === p.verb);
    if (!hostOnly && !verbs.has(p.verb)) return false;
    const isNew = !verbs.has(p.verb);
    const verb: VerbSpec = isNew
      ? {
          name: p.verb,
          family: hostOnly!.family,
          title: hostOnly!.title,
          description: p.description ?? hostOnly!.title,
          opField: p.opField,
          ops: [],
          input: p.input!,
          scope: p.editor ? 'document' : 'none',
          readOnly: p.readOnly,
          destructive: p.destructive,
          openWorld: p.openWorld,
          activity: p.readOnly ? 'read' : 'mutate',
          replaces: [],
        }
      : verbs.get(p.verb)!;
    for (const [op, impl] of Object.entries(p.ops)) {
      const declared = verb.ops.some((o) => o.name === op);
      if (!declared && !hostOnly) {
        host?.logger?.warn(`module '${p.moduleId}': ${p.verb} has no op '${op}'; ignored`);
        continue;
      }
      if (!declared) verb.ops.push({ name: op, consistency: 'n/a' });
      if (p.editor) {
        const provided: Binding = {
          tool: `provider:${p.moduleId}`,
          provided: true,
          needs: impl.needs,
          ...(impl.budgetMs !== undefined ? { budgetMs: impl.budgetMs } : {}),
          run: (args, ctx) => impl.run(args, ctx),
        };
        const d = derived.find((x) => x.adapter.editor === p.editor);
        if (d) {
          // A derived editor's own op wins over its base; a replacement still wins over it.
          const own = (d.own[p.verb] ??= {});
          if (own[op] || d.replace[p.verb]?.[op]) {
            host?.logger?.warn(
              `module '${p.moduleId}': ${p.verb} ${op} already runs in ${p.editor}; the first stays`
            );
            continue;
          }
          own[op] = provided;
          rederive(p.verb);
          continue;
        }
        const a = mergeTargets(p.editor)[0];
        if (!a) continue;
        const ops = (a.bindings[p.verb] ??= {});
        if (ops[op]) {
          host?.logger?.warn(
            `module '${p.moduleId}': ${p.verb} ${op} already runs in ${p.editor}; the engine's binding stays`
          );
          continue;
        }
        ops[op] = provided;
        rederive(p.verb);
      } else {
        const ops = hostOps.get(p.verb) ?? {};
        ops[op] ??= impl;
        hostOps.set(p.verb, ops);
      }
    }
    if (isNew && p.meta) hostMeta.set(verb.name, p.meta);
    if (isNew) define(verb, hostVerbHandler(verb));
    else refreshOps(verb.name);
    return true;
  }

  function applyPending(): void {
    pending = pending.filter((p) => !applyProvider(p));
  }

  // ── registration ──────────────────────────────────────────────────────────

  function registerGenerated(): void {
    for (const g of GENERATED) {
      if (registered.has(g.name) || !isToolAllowedInEdition(g.name, EDITION)) continue;
      const built = buildGenerated(g, opts.spec);
      if (!built) continue;
      for (const [editor, ops] of Object.entries(built.bindings) as [
        EditorId,
        Record<string, Binding>,
      ][]) {
        for (const a of mergeTargets(editor)) {
          a.bindings[g.name] = { ...ops, ...(a.bindings[g.name] ?? {}) };
        }
      }
      rederive(g.name);
      if (offeredNowhere(built.verb)) continue;
      define(built.verb);
    }
  }

  const mod: VerbsModule = {
    manifest: { id: 'verbs', name: 'Editmamei Verbs', abi: KERNEL_ABI },
    registered,
    engine: () => engine,
    target: async (name, args) => {
      const verb = verbs.get(name);
      return verb && engine ? engine.target(verb, args) : undefined;
    },
    historySpan: async (document) => engine?.openSpan(document),
    askedChecks: (document) => engine?.askedChecks(document) ?? [],
    available: (editor, verb, op) => {
      const r = engine?.router;
      const bindings = r?.adapter(editor as EditorId)?.bindings;
      const ops = bindings && Object.hasOwn(bindings, verb) ? bindings[verb] : undefined;
      if (!r || !ops) return false;
      if (op !== undefined && !Object.hasOwn(ops, op)) return false;
      const asked = op === undefined ? Object.keys(ops) : [op];
      return asked.some((o) => r.available(editor as EditorId, verb, o) !== undefined);
    },
    register(h: HostApi): void {
      host = h;
      engine = new VerbEngine({
        adapters,
        spec: opts.spec,
        invoke: (name, args) => h.invokeTool(name, args),
        has,
        executeScript: (body, timeoutMs) => h.executeScript(body, timeoutMs),
        defaultEditor: () => defaultEditorSetting(),
        onScriptWork: opts.onScriptWork,
        ...(opts.missing ? { missing: opts.missing } : {}),
        ...(opts.lookedForEditors ? { lookedForEditors: opts.lookedForEditors } : {}),
        ...(opts.sessionKey ? { sessionKey: opts.sessionKey } : {}),
        ...(opts.previewsAllowed ? { previewsAllowed: opts.previewsAllowed } : {}),
        ...(opts.strictCritic ? { strictCritic: opts.strictCritic } : {}),
      });
      for (const base of CORE_VERBS) {
        if (!isToolAllowedInEdition(base.name, EDITION)) continue;
        const { verb, bindings } = withNativeOps(base, opts.spec);
        for (const [editor, ops] of Object.entries(bindings) as [
          EditorId,
          Record<string, Binding>,
        ][]) {
          for (const a of mergeTargets(editor)) {
            a.bindings[verb.name] = { ...ops, ...(a.bindings[verb.name] ?? {}) };
          }
        }
        rederive(verb.name);
        if (verb.name === 'status') {
          define(verb, async () => {
            try {
              return await status();
            } catch (e) {
              if (e instanceof VerbError) return errorResult(e);
              throw e;
            }
          });
        } else if (verb.name === 'run_steps') {
          define(verb, async (args) => {
            try {
              return await engine!.withOnePicture(() =>
                runSteps(
                  {
                    scope: stepScope,
                    invoke: (name, a) => h.invokeTool(name, a),
                    has,
                    loadedEditors: () => engine!.router.loaded(),
                    ...(opts.stepsTeam ? { team: opts.stepsTeam } : {}),
                    ...(opts.stepsServedOnly
                      ? {
                          served: (name: string) => registered.has(name) && has(name),
                          oldNames: editorSet.builtinOnly,
                        }
                      : {}),
                    ...(opts.stepsRefused?.length ? { refused: new Set(opts.stepsRefused) } : {}),
                  },
                  args
                )
              );
            } catch (e) {
              if (e instanceof VerbError) return errorResult(e);
              throw e;
            }
          });
        } else if (verb.name === 'tool_guide') {
          define(verb, async (args) => toolGuide(args));
        } else if (verb.name === 'plan_edit') {
          define(
            verb,
            (args) =>
              planEdit(engine!, args, async (rest) => {
                const result = await engine!.call(verb, rest);
                const supplied = adapters.some((a) => a.bindings[verb.name]);
                return supplied
                  ? result
                  : orGeneralPlan(result, rest.op, plansDesign(rest) ? 'design' : rest.job);
              }),
            true
          );
        } else if (verb.name === 'inspect') {
          define(
            verb,
            (args) =>
              normalizeCall(verb, args).what === 'documents'
                ? documentsEverywhere()
                : engine!.call(verb, args),
            true
          );
        } else if (!offeredNowhere(verb)) {
          define(verb);
        } else {
          hidden.push(verb);
        }
      }
      registerGenerated();
      rederiveAll();
      checkDerivations();
      // Ops modules supplied before this point, then every later one as it arrives.
      if (opts.ops) {
        pending = [...opts.ops.all()];
        applyPending();
        opts.ops.onRegister((p) => {
          if (applyProvider(p)) settle();
          else pending.push(p);
        });
      }
      settle();
    },
    refresh(): void {
      if (!host) return;
      hidden = hidden.filter((verb) => {
        if (offeredNowhere(verb)) return true;
        define(verb);
        return false;
      });
      registerGenerated();
      applyPending();
      settle();
    },
  };
  return mod;
}

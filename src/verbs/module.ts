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
import { documentField, editorField, formatDoc } from './documents.js';
import { VerbEngine, errorResult } from './engine.js';
import { buildGenerated } from './generate.js';
import {
  renderGuide,
  renderToolGuide,
  searchGuides,
  servedProperties,
  type PlainTool,
} from './guide.js';
import { listsOpFields, opsTaking } from './define.js';
import { withNativeOps } from './native.js';
import { normalizeCall } from './check-args.js';
import { runSteps } from './steps.js';
import { defaultEditorSetting } from './router.js';
import { rawDevelopersHere } from './raw-develop.js';
import { DEVELOPER_LABEL, type RawDeveloperId } from '../raw/developers.js';
import { DEFAULT_SCRIPT_TIMEOUT_MS, TOOL_TIMEOUT_BUDGETS_MS } from '../utils/operation-timeouts.js';
import {
  EDITORS,
  EDITOR_LABEL,
  VerbError,
  type Binding,
  type EditorAdapter,
  type EditorId,
  type VerbSpec,
  isDirect,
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
    "Advanced: extra fields for the editor's own tool behind this call, for an option the verb doesn't name. Each is checked against that tool; one that didn't apply is reported back.",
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
}

/** Read an editor's ping result into what status reports. */
export function editorDetail(editor: EditorId, ping: ToolResult | undefined): EditorDetail {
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
    ...(s.starting === true ? { starting: true } : {}),
    notes: EDITOR_NOTES[editor] ?? [],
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
  /** A tool tools/list shows that isn't a verb, so tool_guide can answer for it. */
  served?(name: string): PlainTool | undefined;
}

export interface VerbsModule extends EditmameiModule {
  /** Register generated verbs whose tools appeared since (a Pro module that loaded later). */
  refresh(): void;
  /** Every verb registered so far. */
  readonly registered: ReadonlySet<string>;
  engine(): VerbEngine | undefined;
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

/** Each adapter's own bindings, plus the generated verbs' bindings merged in at registration. */
function cloneAdapters(adapters: readonly EditorAdapter[]): EditorAdapter[] {
  return adapters.map((a) => ({
    ...a,
    bindings: Object.fromEntries(Object.entries(a.bindings).map(([v, ops]) => [v, { ...ops }])),
  }));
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
  const registered = new Set<string>();
  const verbs = new Map<string, VerbSpec>();
  /** The registered tool spec of each verb, kept to update its op list in place. */
  const specs = new Map<string, ToolSpec>();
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
   * The verb as this edition serves it. An op no editor here may run, and that is not tiered
   * pro, is left out: its description line, its guide section and the fields only it takes.
   */
  function served(verb: VerbSpec): VerbSpec {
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
      .join('\n');
    // The tools behind the ops left out aren't old names anyone used here.
    const hidden = new Set(
      adapters.flatMap((a) => gone.map((g) => a.bindings[verb.name]?.[g]?.tool ?? ''))
    );
    const replaces = verb.replaces.filter((t) => !hidden.has(t));
    return { ...verb, ops, description, replaces, input: { ...verb.input, properties } };
  }

  function toolSpec(whole: VerbSpec): ToolSpec {
    const verb = served(whole);
    const properties: Record<string, unknown> = servedProperties(verb, {
      ...(verb.input.properties ?? {}),
    });
    if (verb.opField && properties[verb.opField]) {
      const p = properties[verb.opField] as Record<string, unknown>;
      const offered = verb.ops.map((o) => o.name).filter((op) => opOffered(verb.name, op));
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
    if (scopes.has('document')) properties.document = documentField;
    if ([...scopes].some((sc) => sc !== 'document')) properties.editor = editorField;
    if (verb.name !== 'status' && verb.name !== 'run_steps') {
      properties.editor_options = editorOptionsField;
    }
    return {
      name: verb.name,
      title: verb.title,
      description: verb.description,
      inputSchema: { ...verb.input, type: 'object', properties },
      annotations: {
        title: verb.title,
        ...(verb.readOnly ? { readOnlyHint: true } : {}),
        ...(verb.destructive ? { destructiveHint: true } : {}),
      },
      _meta: {
        ...(hostMeta.get(verb.name) ?? {}),
        'editmamei/family': verb.family,
        'editmamei/family_title': FAMILIES[verb.family].title,
      },
    } as ToolSpec;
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
    const def: ToolDefinition = {
      tool,
      handler: handler ?? ((args) => engine!.call(verb, args)),
      ...(viaEngine ? { checksRequiredArgs: true } : {}),
      // Read at each call: a module may add ops (and their budgets) after the verb is defined.
      get budgetMs() {
        return verbBudgetMs(adapters, hostOps.get(verb.name), verb.name);
      },
    };
    host!.registerTools([def]);
    registered.add(verb.name);
  }

  // ── engine-level verbs ────────────────────────────────────────────────────

  /** tool_guide: one verb's guide in full, or the verbs and ops a query points at. */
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
      const verb = found && served(found);
      const plain = found ? undefined : opts.served?.(args.tool);
      if (plain) {
        if (typeof args.op === 'string') return refuse(`${plain.name} has no ops.`);
        const g = renderToolGuide(plain);
        return { content: [{ type: 'text', text: g.text }], structuredContent: g.structured };
      }
      if (!verb) {
        const near = searchGuides(verbs.values(), args.tool).map((m) => m.tool);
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
      const g = renderGuide(verb, { editorsFor, hidden }, op);
      return { content: [{ type: 'text', text: g.text }], structuredContent: g.structured };
    }
    if (typeof args.query === 'string' && args.query.trim()) {
      const matches = searchGuides([...verbs.values()].map(served), args.query);
      const text = matches.length
        ? matches.map((m) => `- ${m.tool}${m.op ? ` op ${m.op}` : ''}: ${m.why}`).join('\n') +
          '\nThen: tool_guide tool=<name> for how to call it.'
        : `Nothing matches "${args.query}". status lists every tool.`;
      return { content: [{ type: 'text', text }], structuredContent: { matches } };
    }
    return refuse('Give tool (and op) for one tool’s guide, or query to search.');
  }

  async function documentsEverywhere(): Promise<ToolResult> {
    const out: { document: string; editor: EditorId; name: string; active: boolean }[] = [];
    const notes: string[] = [];
    // Every editor at once, each time-boxed: one that is still starting (GIMP's first launch)
    // must not hold up the others' answer.
    const editors = engine!.router.loaded();
    const lists = await Promise.allSettled(
      editors.map((editor) =>
        withTimeout(
          engine!.router.adapter(editor)!.listDocuments(engine!.context()),
          LIST_TIMEOUT_MS,
          'did not answer in time (it may still be starting)'
        )
      )
    );
    lists.forEach((r, i) => {
      const editor = editors[i];
      if (r.status === 'rejected') {
        const e = r.reason;
        notes.push(`${EDITOR_LABEL[editor]}: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      for (const d of r.value) {
        out.push({
          document: formatDoc({ editor, id: d.id }),
          editor,
          name: d.name,
          active: d.active,
        });
      }
    });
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
      structuredContent: { documents: out, unreachable: notes },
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
        const ping = adapter.ping
          ? await withTimeout(adapter.ping(), LIST_TIMEOUT_MS, 'did not answer in time').catch(
              () => undefined
            )
          : adapter.presenceTool
            ? await ask(adapter.presenceTool)
            : undefined;
        const detail = editorDetail(editor, ping && !ping.isError ? ping : undefined);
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
    const [docs, details] = await Promise.all([documentsEverywhere(), editorDetails(loaded)]);
    const families = Object.values(FAMILIES).map((f) => ({
      family: f.id,
      title: f.title,
      purpose: f.purpose,
      verbs: [...verbs.values()]
        .filter((v) => v.family === f.id)
        .map((v) => ({
          verb: v.name,
          ops: v.ops.map((o) => ({
            op: o.name,
            consistency: o.consistency,
            editors: loaded.filter((e) => r.available(e, v.name, o.name) !== undefined),
          })),
        })),
      host_only: HOST_ONLY.filter((h) => h.family === f.id).map((h) => h.name),
      tools: Object.keys(TOOL_FAMILIES).filter(
        (name) => TOOL_FAMILIES[name] === f.id && opts.served?.(name) !== undefined
      ),
    }));
    const lines = families
      .filter((f) => f.verbs.length || f.tools.length)
      .map((f) => `${f.title}: ${[...f.verbs.map((v) => v.verb), ...f.tools].join(', ')}`);
    const editors = EDITORS.map((e) => ({
      editor: e,
      loaded: loaded.includes(e),
      ...(details[e] ?? {}),
    }));
    const label = (e: (typeof editors)[number]) => {
      const state = !e.loaded
        ? 'not connected'
        : e.starting
          ? 'starting'
          : `connected${e.version ? ` (${e.version})` : ''}`;
      return `${EDITOR_LABEL[e.editor]} ${state}`;
    };
    const extra = editors.flatMap((e) => [
      ...(e.degraded?.length
        ? [`${EDITOR_LABEL[e.editor]}: some checks failed (${e.degraded.join(', ')}).`]
        : []),
      ...(e.adobe_credit_tools_off ? [e.adobe_credit_tools_off] : []),
      ...(e.loaded && e.notes?.length ? [`${EDITOR_LABEL[e.editor]}: ${e.notes.join(' ')}`] : []),
    ]);
    // One update notice per server: the first ping carries it.
    const notice = editors.find((e) => e.update_notice)?.update_notice;
    const raw = rawDevelopersListed(loaded.includes('photoshop') && has('ps_develop_raw'));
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
            `${(docs.content?.[0] as { text: string }).text}\n\n${lines.join('\n')}`,
        },
      ],
      structuredContent: {
        editors,
        default_editor: defaultEditorSetting() ?? null,
        recent_document: engine!.recentDocument ? formatDoc(engine!.recentDocument) : null,
        documents: (docs.structuredContent as { documents: unknown }).documents,
        unreachable: (docs.structuredContent as { unreachable: string[] }).unreachable,
        families,
        raw_developers: raw,
      },
    };
  }

  // ── op providers (kernel ABI 3) ───────────────────────────────────────────

  /** Rebuild a registered verb's op list in place, after a provider added ops. */
  function refreshOps(name: string): void {
    const verb = verbs.get(name);
    const spec = specs.get(name);
    if (!verb || !spec) return;
    const fresh = toolSpec(verb);
    spec.inputSchema = fresh.inputSchema;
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
        const a = adapters.find((x) => x.editor === p.editor);
        if (!a) continue;
        const ops = (a.bindings[p.verb] ??= {});
        if (ops[op]) {
          host?.logger?.warn(
            `module '${p.moduleId}': ${p.verb} ${op} already runs in ${p.editor}; the engine's binding stays`
          );
          continue;
        }
        ops[op] = {
          tool: `provider:${p.moduleId}`,
          provided: true,
          needs: impl.needs,
          ...(impl.budgetMs !== undefined ? { budgetMs: impl.budgetMs } : {}),
          run: (args, ctx) => impl.run(args, ctx),
        };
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
        const a = adapters.find((x) => x.editor === editor);
        if (a) a.bindings[g.name] = { ...ops, ...(a.bindings[g.name] ?? {}) };
      }
      if (offeredNowhere(built.verb)) continue;
      define(built.verb);
    }
  }

  const mod: VerbsModule = {
    manifest: { id: 'verbs', name: 'Editmamei Verbs', abi: KERNEL_ABI },
    registered,
    engine: () => engine,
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
      });
      for (const base of CORE_VERBS) {
        if (!isToolAllowedInEdition(base.name, EDITION)) continue;
        const { verb, bindings } = withNativeOps(base, opts.spec);
        for (const [editor, ops] of Object.entries(bindings) as [
          EditorId,
          Record<string, Binding>,
        ][]) {
          const a = adapters.find((x) => x.editor === editor);
          if (a) a.bindings[verb.name] = { ...ops, ...(a.bindings[verb.name] ?? {}) };
        }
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
              return await runSteps(
                {
                  invoke: (name, a) => h.invokeTool(name, a),
                  has,
                  loadedEditors: () => engine!.router.loaded(),
                },
                args
              );
            } catch (e) {
              if (e instanceof VerbError) return errorResult(e);
              throw e;
            }
          });
        } else if (verb.name === 'tool_guide') {
          define(verb, async (args) => toolGuide(args));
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
      // Ops modules supplied before this point, then every later one as it arrives.
      if (opts.ops) {
        pending = [...opts.ops.all()];
        applyPending();
        opts.ops.onRegister((p) => {
          if (!applyProvider(p)) pending.push(p);
        });
      }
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
    },
  };
  return mod;
}

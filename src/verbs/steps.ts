/**
 * run_steps: several calls in one round trip, in any editor. Steps name verbs or old per-editor
 * tools; an old name runs exactly as before (saved step lists keep working) and the result names
 * the verb that replaces it, so the step list can be updated when convenient.
 *
 * on_error=rollback is Photoshop's history rollback: it hands the list to ps_sequence, and only
 * when nothing in it can move the history cursor or switch documents behind rollback's back.
 *
 * A failed step is classed as it would be on its own. When every failed step has the same class,
 * the result names it (`error_class`), so the call is counted under its cause.
 */
import { REPLACE_LAST, saysReplace } from './correct/last.js';
import type { ToolResult } from '../core/tool-registry.js';
import { stepErrorClass } from '../telemetry/activity.js';
import { RENAMED_TOOLS } from './catalog.js';
import { coveringVerb } from './legacy.js';
import { VerbError, type VerbSpec } from './types.js';
import { SEQUENCE_OVERALL_TIMEOUT_MS } from '../utils/operation-timeouts.js';

export const MAX_STEPS = 25;

/** Steps never run inside run_steps: nesting, and tools that ask the person to approve. */
const REFUSED_STEPS = new Set([
  'run_steps',
  'ps_sequence',
  'relight',
  'ps_relight',
  'ps_generative_remove',
]);

/** Steps that open or create the document the rest of the list works on. */
const OPENING_STEPS = new Set([
  'open_photo',
  'new_canvas',
  'ps_open_document',
  'ps_create_document',
  'gimp_open_document',
  'gimp_create_document',
]);

/** Verbs that move or leave the document in ways Photoshop's history can't undo. */
const ROLLBACK_UNSAFE_VERBS = new Set([
  'open_photo',
  'new_canvas',
  'close_photo',
  'export_photo',
  'history',
  'batch',
  'edit_set',
  'actions',
]);

/** What a person set for their team, for the steps of one list: no interceptor sees those. */
export interface StepsTeam {
  /** The arguments of a step with what the person set where it says nothing. */
  filledIn(name: string, args: Record<string, unknown>): Record<string, unknown>;
  /** Keep what the answer of a step that went well adds for the AI. */
  hear(name: string, args: Record<string, unknown>, result: ToolResult): void;
  /** The answer of the whole list with what was kept, each line once. */
  tell(result: ToolResult): ToolResult;
}

export interface StepsDeps {
  invoke(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  has(name: string): boolean;
  /** Editors loaded now, for deciding whether a verb list is Photoshop-only. */
  loadedEditors(): string[];
  /**
   * A host that serves only verbs (Connect): a step may name only a verb this returns true for.
   * An old name is refused with its verb, and the tools registered underneath can't be reached.
   */
  served?(name: string): boolean;
  /** What a step acts on: a document it can be given, none, or a new one. Undefined: not a verb. */
  scope?(tool: string, args: Record<string, unknown>): VerbSpec['scope'] | undefined;
  /** Verbs this host never runs as a step, besides the engine's own list. */
  refused?: ReadonlySet<string>;
  /** False on a host whose surface never had old names: an old name is only "not available". */
  oldNames?: boolean;
  /** The person's team settings, read once for the list. */
  team?(): StepsTeam;
  /** The clock, in ms; Date.now when left out. */
  now?(): number;
}

const PLACEHOLDER = /\{([a-z_]+)\}/g;

/** Fill {name} placeholders in every string; refuse one left unfilled. */
function fill(value: unknown, vars: Record<string, string>, missing: Set<string>): unknown {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER, (whole, key: string) => {
      if (key in vars) return vars[key];
      missing.add(key);
      return whole;
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars, missing));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars, missing)]));
  }
  return value;
}

interface Step {
  tool: string;
  args: Record<string, unknown>;
}

function parseSteps(
  value: unknown,
  deps: Pick<StepsDeps, 'has' | 'served' | 'refused' | 'oldNames'>
): Step[] {
  const has = deps.has;
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_STEPS) {
    throw new VerbError(`steps must be a list of 1 to ${MAX_STEPS} calls.`, 'bad_input');
  }
  return value.map((raw, i) => {
    const n = i + 1;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new VerbError(`step ${n}: expected {tool, args}.`, 'bad_input');
    }
    const { tool, args } = raw as { tool?: unknown; args?: unknown };
    if (typeof tool !== 'string' || !tool) {
      throw new VerbError(`step ${n}: tool must be a name.`, 'bad_input');
    }
    if (REFUSED_STEPS.has(tool) || deps.refused?.has(tool)) {
      throw new VerbError(
        `step ${n}: ${tool} can't run inside run_steps (it nests, or asks for approval). Call it on its own.`,
        'bad_input'
      );
    }
    if (deps.served && !deps.served(tool)) {
      const verb =
        deps.oldNames === false
          ? undefined
          : (coveringVerb(tool) ??
            (Object.hasOwn(RENAMED_TOOLS, tool) ? RENAMED_TOOLS[tool] : undefined));
      throw new VerbError(
        verb && deps.served(verb)
          ? `step ${n}: ${tool} is an old name; use ${verb}.`
          : `step ${n}: ${tool} isn't available here.`,
        'bad_input'
      );
    }
    if (!has(tool) && Object.hasOwn(RENAMED_TOOLS, tool)) {
      throw new VerbError(
        `step ${n}: ${tool} is now ${RENAMED_TOOLS[tool]}; use that name.`,
        'bad_input'
      );
    }
    if (!has(tool)) {
      throw new VerbError(`step ${n}: ${tool} isn't available in this session.`, 'bad_input');
    }
    if (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args))) {
      throw new VerbError(`step ${n}: args must be an object.`, 'bad_input');
    }
    return { tool, args: (args as Record<string, unknown> | undefined) ?? {} };
  });
}

/**
 * The steps with the document the call names beside them, in each that takes one and names none. A
 * step after one that opens a photo is left alone: it works on what was opened.
 */
function onDocument(steps: Step[], document: unknown, scope: StepsDeps['scope']): Step[] {
  let opened = false;
  return steps.map((s, i) => {
    if (opened) return s;
    const takes = scope?.(s.tool, s.args);
    if (takes === 'opens' || OPENING_STEPS.has(s.tool)) {
      opened = true;
      return s;
    }
    if (/^(ps|gimp|pc)_/.test(s.tool)) {
      throw new VerbError(
        `step ${i + 1}: ${s.tool} is an old name, which takes no document. Use ${coveringVerb(s.tool) ?? 'a verb'}, or leave out document to work on the current photo.`,
        'bad_input'
      );
    }
    const names = s.args.document !== undefined || s.args.document_id !== undefined;
    return takes === 'document' && !names ? { ...s, args: { document, ...s.args } } : s;
  });
}

function firstLine(r: ToolResult): string {
  const t = r.content?.find((c) => c.type === 'text');
  const text = t && 'text' in t ? String(t.text) : '';
  return text.split('\n')[0].slice(0, 300);
}

/** What a step's own answer says beyond its line: where it landed, and what became of the last edit. */
function toldBy(r: ToolResult): { told?: Record<string, unknown> } {
  const sc = r.structuredContent ?? {};
  const told = Object.fromEntries(
    ['target', 'replaced', 'last_edit', 'checkpoint_id', 'note'].flatMap((k) =>
      sc[k] === undefined ? [] : [[k, sc[k]]]
    )
  );
  return Object.keys(told).length ? { told } : {};
}

/** Old names in the list and the verb that replaces each. */
function legacyHints(steps: Step[]): { step: number; tool: string; verb: string }[] {
  const out: { step: number; tool: string; verb: string }[] = [];
  steps.forEach((s, i) => {
    const verb = coveringVerb(s.tool);
    if (verb) out.push({ step: i + 1, tool: s.tool, verb });
  });
  return out;
}

/** The one class every failure has; undefined when there is none, or they differ. */
function sharedClass(classes: (string | undefined)[]): string | undefined {
  return classes.every((c) => c === classes[0]) ? classes[0] : undefined;
}

/**
 * The class of the step that stopped a rolled-back ps_sequence. Undefined when the rollback did
 * not complete (that is its own failure) or the step never ran (the message says it timed out).
 */
function rolledBackClass(r: ToolResult): string | undefined {
  const sc = r.structuredContent as
    | {
        rolled_back?: boolean;
        cap_exceeded?: boolean;
        failed_step?: { index: number; tool: string } | null;
        steps?: { index: number; result?: ToolResult }[];
        final?: ToolResult;
      }
    | undefined;
  if (!r.isError || !sc?.rolled_back || sc.cap_exceeded || !sc.failed_step) return undefined;
  const { index, tool } = sc.failed_step;
  // return=full keeps every step's result; the summary keeps the last one, which is the failure.
  const result = sc.steps?.find((s) => s.index === index)?.result ?? sc.final;
  return result ? stepErrorClass(tool, result) : undefined;
}

export async function runSteps(
  deps: StepsDeps,
  args: Record<string, unknown>
): Promise<ToolResult> {
  let raw = args.steps;
  if (args.vars !== undefined) {
    if (!args.vars || typeof args.vars !== 'object' || Array.isArray(args.vars)) {
      throw new VerbError(
        'vars is an object of name: text, like {"input": "C:/photos/a.jpg"}.',
        'bad_input'
      );
    }
  }
  const vars = Object.fromEntries(
    Object.entries((args.vars as Record<string, unknown>) ?? {}).map(([k, v]) => [k, String(v)])
  );
  const missing = new Set<string>();
  raw = fill(raw, vars, missing);
  const document = fill(args.document, vars, missing) ?? undefined;
  let steps = parseSteps(raw, deps);
  if (missing.size) {
    throw new VerbError(
      `Fill these in with vars before running: ${[...missing].join(', ')}.`,
      'bad_input',
      { missing: [...missing] }
    );
  }
  const onError = (args.on_error as string | undefined) ?? 'stop';
  if (!['stop', 'continue', 'rollback'].includes(onError)) {
    throw new VerbError('on_error is stop, continue or rollback.', 'bad_input');
  }
  if (document !== undefined) {
    if (onError === 'rollback') {
      throw new VerbError(
        'rollback steps act on the current document only; leave out document.',
        'bad_input'
      );
    }
    steps = onDocument(steps, document, deps.scope);
  }
  const hints = legacyHints(steps);
  const hintText = hints.length
    ? `\nOld names in this list (they still run): ${hints.map((h) => `step ${h.step} ${h.tool} is now ${h.verb}`).join('; ')}.`
    : '';
  const team = deps.team?.();
  const set = (s: Step): Step => (team ? { ...s, args: team.filledIn(s.tool, s.args) } : s);

  if (onError === 'rollback') {
    const photoshopOnly = deps.loadedEditors().every((e) => e === 'photoshop');
    steps.forEach((s, i) => {
      const verb = !/^(ps|gimp|pc)_/.test(s.tool);
      if (verb && ROLLBACK_UNSAFE_VERBS.has(s.tool)) {
        throw new VerbError(
          `step ${i + 1}: rollback can't undo ${s.tool}. Use on_error stop or continue, or drop that step.`,
          'bad_input'
        );
      }
      if (verb && saysReplace(s.args[REPLACE_LAST] ?? false) !== false) {
        throw new VerbError(
          `step ${i + 1}: rollback can't undo ${REPLACE_LAST}, which takes back an edit made before. Use on_error stop or continue, or leave ${REPLACE_LAST} out.`,
          'bad_input'
        );
      }
      if (verb && (s.args.document !== undefined || s.args.editor !== undefined)) {
        throw new VerbError(
          `step ${i + 1}: rollback steps act on the current document only; leave out document and editor.`,
          'bad_input'
        );
      }
      if ((verb && !photoshopOnly) || /^(gimp|pc)_/.test(s.tool)) {
        throw new VerbError(
          'on_error rollback is Photoshop history rollback: it needs a Photoshop-only session and step list.',
          'bad_input'
        );
      }
    });
    if (!deps.has('ps_sequence')) {
      throw new VerbError(
        'Rollback needs Photoshop, which isn’t available here.',
        'not_on_this_host'
      );
    }
    const r = await deps.invoke('ps_sequence', {
      steps: steps.map(set),
      on_error: 'rollback',
      ...(args.return !== undefined ? { return: args.return } : {}),
    });
    const cause = rolledBackClass(r);
    if (!hints.length && !cause) return r;
    return {
      ...r,
      ...(hints.length
        ? { content: [...(r.content ?? []), { type: 'text' as const, text: hintText.trim() }] }
        : {}),
      structuredContent: {
        ...(r.structuredContent ?? {}),
        ...(hints.length ? { legacy_names: hints } : {}),
        ...(cause ? { error_class: cause } : {}),
      },
    };
  }

  const results: {
    step: number;
    tool: string;
    ok: boolean;
    message: string;
    error_class?: string;
    told?: Record<string, unknown>;
  }[] = [];
  const full: ToolResult['content'] = [];
  const now = deps.now ?? Date.now;
  const startedAt = now();
  let capped: { step: number; tool: string } | null = null;
  for (const [i, asked] of steps.entries()) {
    // Checked between steps only: a step already running is never cut short, and each step
    // keeps its own full budget however long the list has run.
    if (now() - startedAt > SEQUENCE_OVERALL_TIMEOUT_MS) {
      capped = { step: i + 1, tool: asked.tool };
      results.push({
        step: i + 1,
        tool: asked.tool,
        ok: false,
        message: `Sequence exceeded its ${SEQUENCE_OVERALL_TIMEOUT_MS}ms budget before this step could run.`,
        error_class: 'timeout',
      });
      break;
    }
    const s = set(asked);
    let r: ToolResult;
    try {
      r = await deps.invoke(s.tool, s.args);
    } catch (e) {
      r = {
        content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }],
        isError: true,
      };
    }
    if (!r.isError) team?.hear(s.tool, s.args, r);
    results.push({
      step: i + 1,
      tool: s.tool,
      ok: !r.isError,
      message: firstLine(r),
      ...(r.isError ? { error_class: stepErrorClass(s.tool, r) } : {}),
      ...toldBy(r),
    });
    if (args.return === 'full') full.push(...(r.content ?? []));
    // A failed open always stops: the steps after it would otherwise land on whatever document
    // happens to be active.
    if (r.isError && (onError === 'stop' || OPENING_STEPS.has(s.tool))) break;
  }
  const failures = results.filter((r) => !r.ok);
  const failed = failures.length;
  const cause = sharedClass(failures.map((r) => r.error_class));
  const lines = results.map(
    (r) =>
      `${r.ok ? 'ok' : 'FAILED'} ${r.step}. ${r.tool}: ${r.message}${typeof r.told?.note === 'string' ? ` ${r.told.note}` : ''}`
  );
  const stopped = capped !== null || results.length < steps.length;
  // With continue, a failed step is the caller's accepted outcome and is reported (and counted) as
  // that step; the call itself fails only when it couldn't run every step (a failed open, or the
  // overall budget). ps_sequence decides success the same way.
  const isError = failed > 0 && (onError !== 'continue' || stopped);
  // Worded as ps_sequence words it, so both read as a timeout.
  const head = capped
    ? `Sequence exceeded its ${SEQUENCE_OVERALL_TIMEOUT_MS}ms budget before step ${capped.step} (${capped.tool}) could run; stopped after ${capped.step - 1}/${steps.length} step(s).`
    : `${results.length - failed} of ${steps.length} steps ran${failed ? `, ${failed} failed` : ''}${stopped ? (onError === 'continue' ? '; stopped at a failed open' : '; stopped at the first failure') : ''}.`;
  const result: ToolResult = {
    content: [
      {
        type: 'text',
        text: `${head}\n` + lines.join('\n') + hintText,
      },
      ...full,
    ],
    ...(isError ? { isError: true } : {}),
    structuredContent: {
      steps: results,
      completed: results.length - failed,
      failed,
      stopped,
      ...(cause ? { error_class: cause } : {}),
      ...(hints.length ? { legacy_names: hints } : {}),
    },
  };
  return team ? team.tell(result) : result;
}

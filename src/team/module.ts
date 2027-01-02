/**
 * The team's settings at work. Wraps the client's own calls of the few tools a setting is about:
 * it fills in a value the call left open, or adds what the person chose to the plan or guide the AI
 * reads next. The settings are read on every call, so a change applies without a restart. With none
 * set, every call and answer passes through untouched.
 */
import type { EditmameiModule, ToolInterceptor } from '../kernel/host-api.js';
import { KERNEL_ABI } from '../kernel/host-api.js';
import type { ToolResult } from '../core/tool-registry.js';
import type { StepsTeam } from '../verbs/steps.js';
import type { TeamSettings } from '../core/team-settings.js';
import { asColor } from '../verbs/correct/form.js';
import { notForGimpCanvas } from '../verbs/families/document/gimp.js';
import { plansDesign } from '../verbs/pro-schemas.js';
import {
  designWords,
  firstWords,
  HEADING,
  LEVELS,
  photoWords,
  reviewWords,
  soundWords,
  videoWords,
} from './words.js';

type Args = Record<string, unknown>;

export interface TeamDeps {
  /** The saved settings, read now. */
  read(): TeamSettings;
  /** Whether this call may be sent to this editor: it is here, and it can run the tool (and the op) now. */
  usable(editor: string, tool: string, op?: string): boolean;
  /** The editor photos open in, where the person chose one. */
  photoEditor(): string | undefined;
  /** This engine was started for one editor (remote control does it): it keeps that one. */
  editorFixed(): boolean;
}

/** The field the lines go in, beside the text. */
export const TEAM_FIELD = 'team_settings';

const TOOLS = new Set([
  'plan_edit',
  'edit_set',
  'make_graphic',
  'new_canvas',
  'make_video',
  'make_sound',
]);

const given = (v: unknown): boolean =>
  v !== undefined &&
  v !== null &&
  v !== '' &&
  !(typeof v === 'object' && Object.keys(v).length === 0);

/** The result with `lines` after its text, and in structuredContent where it has one. */
function withLines(result: ToolResult, lines: readonly string[]): ToolResult {
  if (!lines.length || result.isError) return result;
  const text = `${HEADING}\n${lines.map((l) => `- ${l}`).join('\n')}`;
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text }],
    ...(result.structuredContent
      ? { structuredContent: { ...result.structuredContent, [TEAM_FIELD]: [...lines] } }
      : {}),
  };
}

/** The editor a new design starts in: the Designer's own, else (`orPhoto`) the one photos open in. */
function designEditor(
  t: TeamSettings,
  deps: TeamDeps,
  call: { tool: string; op?: string; orPhoto?: boolean }
): string | undefined {
  if (deps.editorFixed()) return undefined;
  const editors = [t.design_editor, ...(call.orPhoto ? [deps.photoEditor()] : [])];
  return editors.find((e) => e !== undefined && deps.usable(e, call.tool, call.op));
}

/** Whether GIMP can start this canvas: it takes no name, and few fills and color modes. */
function gimpMakes(args: Args): boolean {
  const { fill } = args;
  const color = typeof fill === 'string' ? asColor(fill) : undefined;
  return !notForGimpCanvas(color ? { ...args, fill: color } : args);
}

/** The arguments with what the person set where the call says nothing. */
export function filledIn(name: string, args: Args, t: TeamSettings, deps: TeamDeps): Args {
  const inEditor = (editor: string | undefined): Args => (editor ? { ...args, editor } : args);
  if (name === 'new_canvas' && !given(args.editor)) {
    const editor = designEditor(t, deps, { tool: name });
    if (editor !== 'gimp' || gimpMakes(args)) return inEditor(editor);
    // Named, since the router could pick GIMP again. With none, GIMP says itself what it can't do.
    const others = [deps.photoEditor(), 'photoshop', 'photocraft'];
    return inEditor(others.find((e) => e && e !== 'gimp' && deps.usable(e, name)));
  }
  if (name === 'plan_edit') {
    const fresh = plansDesign(args) && !given(args.document) && !given(args.editor);
    return fresh && (args.op ?? 'plan') === 'plan'
      ? inEditor(designEditor(t, deps, { tool: name, op: 'plan' }))
      : args;
  }
  // The photos of a page are open in an editor already, and that one builds it.
  if (
    name === 'make_graphic' &&
    args.op === 'build' &&
    !given(args.editor) &&
    !given(args.photos)
  ) {
    const editor = designEditor(t, deps, { tool: name, op: 'build', orPhoto: true });
    // GIMP takes no picture files.
    return editor === 'gimp' && args.slots !== undefined ? args : inEditor(editor);
  }
  if (t.sound_level && !given(args.loudness)) {
    const sounds =
      (name === 'make_sound' && (args.op === 'preview' || args.op === 'render')) ||
      (name === 'make_video' && args.op === 'render' && given(args.audio));
    if (sounds) return { ...args, loudness: LEVELS[t.sound_level] };
  }
  return args;
}

/** What the answer of a call adds for the AI to work by. */
export function linesFor(
  name: string,
  args: Args,
  sc: Record<string, unknown> | undefined,
  t: TeamSettings
): string[] {
  const op = args.op;
  if (name === 'make_video') return op === 'guide' ? videoWords(t) : [];
  if (name === 'make_sound') return op === 'guide' || op === undefined ? soundWords(t) : [];
  const own = typeof sc?.mindset === 'string' && sc.mindset.startsWith('mine-');
  // The start of a set is the plan of its first photo; the others take their look from that one.
  if (name === 'edit_set') return op === 'start' ? photoWords(t, own) : [];
  if (name !== 'plan_edit') return [];
  const design = plansDesign(args) || sc?.job === 'design';
  // Photos side by side each have a mindset of their own, so what may be removed is not said for all of them.
  if (op === 'review') return reviewWords(t, design, own || Array.isArray(sc?.mindsets));
  // The list to choose a mindset from, or the ones that fit some words: no plan yet.
  if (Array.isArray(sc?.mindsets) || op === 'find') {
    const first = t.mindset;
    if (!first || design || (op === 'find' && sc?.basis !== 'default')) return [];
    if (first.startsWith('mine-') && Array.isArray(sc?.mindsets)) {
      const own = Array.isArray(sc.own) ? (sc.own as { my_mindset?: unknown }[]) : [];
      if (!own.some((o) => `mine-${String(o.my_mindset)}` === first)) return [];
    }
    return [firstWords(first)];
  }
  return design ? designWords(t, own) : photoWords(t, own);
}

export function teamInterceptor(deps: TeamDeps): ToolInterceptor {
  return {
    id: 'team-settings',
    applies: (name) => TOOLS.has(name),
    outputFields: {
      [TEAM_FIELD]: {
        type: 'array',
        items: { type: 'string' },
        description: 'What this person set for their team, to work by.',
      },
    },
    async around(call, next) {
      const t = deps.read();
      const args = filledIn(call.name, call.args, t, deps);
      const result = await next(args);
      return withLines(result, linesFor(call.name, args, result.structuredContent, t));
    },
  };
}

/** The same for the steps of one run_steps list, whose calls the interceptor does not see. */
export function teamSteps(deps: TeamDeps): StepsTeam {
  const t = deps.read();
  const lines = new Set<string>();
  return {
    filledIn: (name, args) => filledIn(name, args, t, deps),
    hear: (name, args, result) => {
      for (const line of linesFor(name, args, result.structuredContent, t)) lines.add(line);
    },
    tell: (result) => withLines(result, [...lines]),
  };
}

/** Loaded before any module that wraps calls itself, so its lines come last. */
export function createTeamModule(deps: TeamDeps): EditmameiModule {
  return {
    manifest: { id: 'team', name: 'Editmamei Team', abi: KERNEL_ABI },
    register: (host) => host.interceptTools?.(teamInterceptor(deps)),
  };
}

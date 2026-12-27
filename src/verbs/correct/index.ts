/**
 * Puts a call right instead of refusing it, where what was meant is clear (the rules are in
 * needs/): its form (form.ts), its rules (rules.ts), values only the document knows (fills.ts),
 * another way where the editor lacks one (steps.ts) and what is true of the photo (photo.ts).
 * The answer names every change in `adjusted`, and what the person did not get in `not_done`.
 * What a correction may never decide is in guard.ts.
 */
import type { ToolResult } from '../../core/tool-registry.js';
import { CORE_VERBS } from '../catalog.js';
import { checkVerbArgs, fieldsOfOp, LAYER_FIELDS } from '../check-args.js';
import { listsOpFields } from '../define.js';
import { NEEDS } from '../needs/index.js';
import type { VerbNeeds } from '../needs.js';
import { resolvePlaces, type SurfaceText } from '../places.js';
import { VerbError, type EditorAdapter, type EditorId, type VerbSpec } from '../types.js';
import { namesAPlace } from './form.js';
import { guardedChanges, opIsGuarded } from './guard.js';
import { OTHER_VERBS, SISTERS } from './names.js';
import { openRules, readyCall } from './rules.js';
import { without, type Args, type Work } from './work.js';

export { correctForm, correctStray } from './form.js';
export { correctPhoto } from './photo.js';
export { DocReader } from './read.js';
export { aim, aims, settleTarget, thingIn, toldOf, type Aimed } from './target.js';
export { correctRules, emptied, waitsForDocument } from './rules.js';
export { Work, type Args, type SideCall } from './work.js';

/** What a verb's calls need. A verb this engine doesn't declare has no rules. */
export function needsOf(verb: VerbSpec): VerbNeeds | undefined {
  return listsOpFields(verb) && Object.hasOwn(NEEDS, verb.name) ? NEEDS[verb.name] : undefined;
}

/**
 * The editor whose limits hold for an op: the one its binding names, else the built-in one a host's
 * editor is made from. A host that runs the op itself has limits of its own, which only it knows.
 */
export function rulesEditor(
  adapter: EditorAdapter | undefined,
  verb: string,
  op: string
): EditorId | undefined {
  const named = adapter?.bindings[verb]?.[op]?.rulesOf;
  if (named) return named;
  if (!adapter?.derive) return adapter?.editor;
  return adapter.derive.replace?.[verb]?.[op] ? undefined : adapter.derive.from;
}

const written = (verb: string, args: Args): string => `${verb} ${JSON.stringify(args)}`;

/**
 * Refuses a correction that would decide what only the person's own call may (guard.ts). True when
 * it would, and the call isn't whole either: that is no call to send, and must not run.
 */
export function assertUnguarded(
  verb: VerbSpec,
  given: { op: unknown; args: Args },
  op: string,
  w: Work
): boolean {
  if (!w.changed) return false;
  const fields = guardedChanges(verb, given, { op, args: w.args });
  if (!fields.length) return false;
  if (!passes(verb, op, w.args)) return true;
  throw new VerbError(
    `Nothing was run: the engine doesn't decide ${fields.join(' or ')} itself. If this is what you mean, send it: ${written(verb.name, w.args)}`,
    'bad_input',
    { fields, suggested_call: { verb: verb.name, args: w.args } }
  );
}

/** Refusals that a call to copy answers: the call's own fields. */
const ANSWERABLE = new Set(['bad_input', 'unsupported_field']);

/** A refusal with a whole call to send instead, when the rules can make one. */
export function withReadyCall(
  verb: VerbSpec,
  op: string,
  w: Work,
  editor: EditorId | undefined,
  e: VerbError,
  surface: SurfaceText
): VerbError {
  if (!ANSWERABLE.has(e.code) || e.extra.suggested_call) return e;
  const refused = (e.extra.fields ?? []) as readonly string[];
  if (refused.some((f) => LAYER_FIELDS.has(f))) return e;
  const needs = needsOf(verb);
  const args = w.asked ?? w.args;
  // A call that broke no rule was refused for something else: another like it would be too.
  if (passes(verb, op, w.args) && !openRules(verb, op, w.args, needs, editor).length) return e;
  const ready = readyCall(verb, op, args, needs, editor, w.asked !== undefined);
  if (!ready || !passes(verb, op, ready.args)) return e;
  // A call to delete or close is offered only as it was meant: nothing lost, nothing made up.
  if (ready.from.length + ready.gone.length > 0 && opIsGuarded(verb, op)) return e;
  // Without the place it names, the edit would land somewhere else.
  if (ready.gone.some((k) => namesAPlace(verb, k))) return e;
  // A look one editor has need not be another's.
  if (ready.from.includes('lut')) return e;
  const call = {
    ...ready.args,
    ...resolvePlaces(Object.fromEntries(ready.from.map((f) => [f, ready.args[f]])), surface),
  };
  const gone = [...new Set([...w.gone, ...ready.gone])].filter((f) => !(f in call));
  const own =
    (gone.length ? ` without ${gone.join(', ')}` : '') +
    (ready.from.length ? ` with your own ${ready.from.join(', ')}` : '');
  return new VerbError(
    `${e.message} A call that works${own}: ${written(verb.name, call)}`,
    e.code,
    { ...e.extra, suggested_call: { verb: verb.name, args: call } }
  );
}

/** What the editors say of a layer that isn't there. */
const NOT_THERE = /\bno layer (named|called)\b|\bnot found\b/i;

/**
 * A re-tune of something that isn't there, with the call that adds it instead: a name for a new
 * adjustment is easily given to the field that picks one already there.
 */
export function newInstead(verb: VerbSpec, args: Args, e: VerbError): VerbError | undefined {
  const field = verb.editField;
  const name = field && args[field];
  if (!field || typeof name !== 'string' || !name || !NOT_THERE.test(e.message)) return undefined;
  if (!('name' in (verb.input.properties ?? {}))) return undefined;
  const call = { ...without(args, [field]), name: args.name ?? name };
  return new VerbError(
    `${e.message} ${field} only re-tunes what is there already. To add a new one: ${written(verb.name, call)}`,
    e.code,
    { ...e.extra, suggested_call: { verb: verb.name, args: call } }
  );
}

/** A place for a text that is there, and nothing else to change: moving a layer does that. */
export function movedInstead(
  verb: VerbSpec,
  args: Args,
  e: VerbError,
  offered: (verb: string, op: string) => boolean
): VerbError | undefined {
  if (verb.name !== 'text' || args.op !== 'set' || args.at === undefined) return undefined;
  const move = CORE_VERBS.find((v) => v.name === 'transform_layer')!;
  const { at, ...rest } = without(args, ['op']);
  const call = { op: 'move', ...rest, to: at };
  if (!offered(move.name, 'move') || !passes(move, 'move', call)) return undefined;
  return new VerbError(
    `A text that is there is moved like any layer. Send: ${written(move.name, call)}`,
    e.code,
    { ...e.extra, suggested_call: { verb: move.name, args: call } }
  );
}

/**
 * An op that another verb has, with that call to send. It isn't run from here: apps ask the person about
 * a call by its verb, before the engine sees it.
 */
export function otherVerb(
  verb: VerbSpec,
  args: Args,
  e: VerbError,
  offered: (verb: string, op: string) => boolean
): VerbError {
  const word = verb.opField && args[verb.opField];
  if (typeof word !== 'string' || verb.ops.some((o) => o.name === word)) return e;
  const named = (name: string | undefined): VerbSpec | undefined =>
    CORE_VERBS.find((v) => v.name === name);
  const sister = named(own(SISTERS, verb.name));
  const other = sister?.ops.some((o) => o.name === word) ? sister : named(own(OTHER_VERBS, word));
  if (!other || other === verb) return e;
  const op = other.ops.some((o) => o.name === word) ? word : other.ops[0]!.name;
  if (!offered(other.name, op)) return e;
  const takes = new Set([...fieldsOfOp(other, op), ...LAYER_FIELDS]);
  const call = {
    ...(other === sister && other.opField ? { [other.opField]: op } : {}),
    ...Object.fromEntries(Object.entries(args).filter(([k]) => k !== verb.opField && takes.has(k))),
  };
  const told =
    other.name === word
      ? `${word} is a tool of its own, not part of ${verb.name}.`
      : `${word} is not in ${verb.name}: ${other.name} has it.`;
  if (!passes(other, op, call)) return new VerbError(told, e.code, e.extra);
  return new VerbError(`${told} Send: ${written(other.name, call)}`, e.code, {
    ...e.extra,
    suggested_call: { verb: other.name, args: call },
  });
}

const own = (of: Readonly<Record<string, string>>, k: string): string | undefined =>
  Object.hasOwn(of, k) ? of[k] : undefined;

function passes(verb: VerbSpec, op: string, args: Args): boolean {
  try {
    const checked = checkVerbArgs(verb, op, args);
    if (verb.prepare) verb.prepare(op, checked);
    return true;
  } catch {
    return false;
  }
}

/** The result with what was changed about its call; of a refused one, only what is left undone. */
export function withCorrections(result: ToolResult, w: Work, refused = false): ToolResult {
  const adjusted = refused ? [] : w.adjusted;
  const notDone = [...(refused ? [] : w.notDone), ...w.left];
  if (!adjusted.length && !notDone.length) return result;
  const lines = [
    ...(adjusted.length ? [`adjusted: ${adjusted.join('; ')}`] : []),
    ...(notDone.length ? [`not_done: ${notDone.join('; ')}`] : []),
  ];
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text: lines.join('\n') }],
    structuredContent: {
      ...(result.structuredContent ?? {}),
      ...(adjusted.length ? { adjusted } : {}),
      ...(notDone.length ? { not_done: notDone } : {}),
    },
  };
}

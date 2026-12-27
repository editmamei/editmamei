/**
 * The rules a call breaks (needs/), each put right the way its `fix` says. What can't be is left
 * as it is, and the checks after this refuse it.
 */
import { thinned } from '../../editors/curve-points.js';
import { fieldsOfOp, LAYER_FIELDS } from '../check-args.js';
import { unmet, type FieldIs, type Need, type Unmet, type VerbNeeds } from '../needs.js';
import type { EditorId, VerbSpec } from '../types.js';
import { find } from './fills.js';
import { turned } from './form.js';
import { opIsGuarded } from './guard.js';
import type { DocReader } from './read.js';
import { readsNothing, step } from './steps.js';
import type { Args, Work } from './work.js';

/** Enough passes for a fix that brings another rule in; more means two rules undo each other. */
const PASSES = 8;

const said = (c: FieldIs): string =>
  c.is?.length === 1 && c.is[0] !== undefined ? `${c.field} ${String(c.is[0])}` : c.field;

/** The values of a field this editor has no way to do: the reason for a drop never offers one. */
function lackedValues(field: string, needs: VerbNeeds | undefined, editor: EditorId | undefined) {
  return new Set(
    (needs?.rules ?? []).flatMap((n) =>
      n.kind === 'lacks' && !n.when && n.editors.includes(editor as never)
        ? (n.values?.[field] ?? [])
        : []
    )
  );
}

/** Why a field was dropped, from the rule that says it means nothing here. */
function because(
  { need, fields: lost }: Unmet,
  args: Args,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined
): string {
  switch (need.kind) {
    case 'one_way': {
      const used = need.ways.find(
        (way) => way.some((f) => args[f] !== undefined) && !way.some((f) => lost.includes(f))
      );
      return `${(used ?? []).filter((f) => args[f] !== undefined).join(' and ')} says it already`;
    }
    case 'only_with': {
      if (need.beside.field === '.ext') return 'not for this file type';
      const lacked = lackedValues(need.beside.field, needs, editor);
      const values = need.beside.is?.filter((v) => !lacked.has(v));
      return `only with ${need.beside.field}${values?.length ? ` ${values.join(' or ')}` : ''}`;
    }
    case 'not_with':
      return `not beside ${said(need.beside)}`;
    default:
      return 'no such control in this editor';
  }
}

/** The one field a fix gives a value: the rule's own. */
function fieldOf(u: Unmet): string {
  return u.fields[0]!;
}

function sorted(need: Need & { kind: 'rises' }, w: Work): boolean {
  if ('fields' in need) {
    const [a, b] = need.fields;
    const values = [w.args[a], w.args[b]];
    // One alone is wrong only beside the other's default, so there is nothing to swap.
    if (values.includes(undefined) || values[0] === values[1]) return false;
    w.replace({ ...w.args, [a]: values[1], [b]: values[0] }, `${a} and ${b} swapped`);
    return true;
  }
  const list = [...(w.args[need.list] as Record<string | number, unknown>[])];
  const at = (e: Record<string | number, unknown>) => Number(e[need.by]);
  list.sort((x, y) => at(x) - at(y));
  if (need.strict && list.some((e, i) => i > 0 && at(e) === at(list[i - 1]!))) return false;
  w.replace({ ...w.args, [need.list]: list }, `${need.list} put in rising order`);
  return true;
}

/** The fields a rule could get a value for: the ones it misses, or the one that is half there. */
function gaps({ need, fields }: Unmet, args: Args): readonly string[] {
  switch (need.kind) {
    case 'only_with':
      return args[need.beside.field] === undefined ? [need.beside.field] : [];
    case 'not_with':
      return need.beside.is?.includes(undefined) ? [need.beside.field] : [];
    case 'form':
    case 'same_count':
      return [need.field];
    default:
      return fields.filter((f) => args[f] === undefined);
  }
}

async function put(
  verb: VerbSpec,
  op: string,
  u: Unmet,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined,
  w: Work,
  read: DocReader | undefined
): Promise<boolean> {
  const { need } = u;
  const { fix } = need;
  const guarded = opIsGuarded(verb, op);
  const required = verb.ops.find((o) => o.name === op)?.requires ?? [];
  switch (fix.do) {
    case 'ask':
      return false;
    case 'drop':
      if (guarded || u.fields.some((f) => required.includes(f))) return false;
      return w.drop(u.fields, because(u, w.args, needs, editor));
    case 'leave_out':
      if (guarded || u.fields.some((f) => required.includes(f))) return false;
      return w.leaveOut(u.fields, 'this editor has no control for it');
    case 'set':
      w.set(fix.field, fix.value, `goes with ${u.fields.join(', ')}`);
      return true;
    case 'use': {
      const f = fieldOf(u);
      const was = w.args[f];
      w.set(f, fix.value, was === undefined ? 'was missing; the usual' : `not ${String(was)} here`);
      return true;
    }
    case 'limit': {
      if (need.kind === 'at_most') {
        const list = w.args[need.list] as [number, number][];
        if (guarded || !list.every((p) => Array.isArray(p) && p.length === 2)) return false;
        w.replace(
          { ...w.args, [need.list]: thinned(list, need.most) },
          `${need.list} thinned from ${list.length} to ${need.most}, the most this editor takes; the curve keeps its shape`
        );
        return true;
      }
      if (guarded || need.kind !== 'takes' || !need.range) return false;
      const v = Number(w.args[need.field]);
      const [lo, hi] = need.range;
      const same = turned(need.field, v, { minimum: lo, maximum: hi });
      w.set(need.field, Math.min(hi, Math.max(lo, same)), `from ${v}, past the limit`);
      return true;
    }
    case 'sort':
      return need.kind === 'rises' && sorted(need, w);
    case 'fill': {
      if (!read) return false;
      for (const f of gaps(u, w.args)) {
        const found = await find(verb, op, f, fix.from, w.args, read);
        if (found) {
          w.set(f, found.value, found.why);
          return true;
        }
      }
      return false;
    }
    case 'step':
      if (guarded || !(read || readsNothing(verb, op, u))) return false;
      return step(verb, op, u, w, read);
  }
}

/** Another op that the fields given can only mean. */
function otherOp(verb: VerbSpec, op: string, w: Work): string {
  if (!verb.opField) return op;
  const { label, region } = w.args;
  if (verb.name === 'place_image' && op === 'file') {
    if (label === undefined && region === undefined && w.args.from_document === undefined)
      return op;
    w.replace({ ...w.args, [verb.opField]: 'cut_out' }, `${verb.opField} file read as cut_out`);
    return 'cut_out';
  }
  if (verb.name !== 'select') return op;
  const to =
    op === 'object' && region === undefined && label !== undefined
      ? 'named_object'
      : op === 'named_object' && label === undefined && region !== undefined
        ? 'object'
        : op === 'magic_wand' && w.args.point === undefined && w.args.color !== undefined
          ? 'color_range'
          : op;
  if (to !== op)
    w.replace({ ...w.args, [verb.opField]: to }, `${verb.opField} ${op} read as ${to}`);
  return to;
}

/**
 * Puts the call right, rule by rule. Returns the op it ends with. `read` is absent where nothing
 * may be read from the document yet: rules that need it are then left for later.
 */
export async function correctRules(
  verb: VerbSpec,
  op: string,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined,
  w: Work,
  read?: DocReader
): Promise<string> {
  let now = otherOp(verb, op, w);
  for (let pass = 0; pass < PASSES; pass++) {
    // What the editor lacks goes first, so no other field gives way to one that won't stay.
    const broken = openRules(verb, now, w.args, needs, editor).sort(
      (a, b) => Number(b.need.kind === 'lacks') - Number(a.need.kind === 'lacks')
    );
    let changed = false;
    for (const u of broken) {
      if (await put(verb, now, u, needs, editor, w, read)) {
        changed = true;
        break;
      }
    }
    if (!changed) break;
    const next = verb.opField ? w.args[verb.opField] : undefined;
    if (typeof next === 'string') now = next;
  }
  return now;
}

/** The rules a call still breaks, but for those the editors have always let pass. */
export function openRules(
  verb: VerbSpec,
  op: string,
  args: Args,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined
): Unmet[] {
  const editing = verb.editField !== undefined && args[verb.editField] !== undefined;
  return unmet(needs, op, args, { editor, editing }).filter((u) => !u.need.accepted);
}

/** Whether leaving out what the editor can't do left the call with nothing to do. */
export function emptied(
  op: string,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined,
  w: Work
): boolean {
  // An editor that would let such a call pass counts too: it would say it did something.
  return (
    w.notDone.length > 0 &&
    unmet(needs, op, w.args, { editor }).some((u) => u.need.kind === 'some_of')
  );
}

/** Whether only the document can still tell what the call needs. */
export function waitsForDocument(
  verb: VerbSpec,
  op: string,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined,
  args: Args
): boolean {
  const broken = openRules(verb, op, args, needs, editor);
  return broken.length > 0 && broken.every((u) => ['fill', 'step'].includes(u.need.fix.do));
}

/**
 * The fields of an example call that make a refused call whole: a call to copy and change.
 * `stepped`: the arguments are from before a step, which will be taken again.
 */
export function readyCall(
  verb: VerbSpec,
  op: string,
  args: Args,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined,
  stepped = false
): { args: Args; from: string[]; gone: string[] } | undefined {
  const example = verb.ops.find((o) => o.name === op)?.example as Args | undefined;
  const taken = new Set([...fieldsOfOp(verb, op), ...LAYER_FIELDS]);
  const own = Object.fromEntries(Object.entries(args).filter(([k]) => taken.has(k)));
  /** What would settle a rule by adding to the call. */
  const wants = ({ need, fields }: Unmet): readonly string[] =>
    need.kind === 'not_with' && need.beside.is?.includes(undefined) ? [need.beside.field] : fields;
  const open = (a: Args) =>
    openRules(verb, op, a, needs, editor).filter((u) => !stepped || u.need.fix.do !== 'step');
  const from: string[] = [];
  const left = Object.keys(args).filter((k) => !taken.has(k) && args[k] !== undefined);
  let call = own;
  for (let i = 0; i < PASSES; i++) {
    const u = open(call)[0];
    if (!u)
      return {
        args: { ...(verb.opField ? { [verb.opField]: op } : {}), ...call },
        from,
        gone: left,
      };
    const add = wants(u).filter((f) => call[f] === undefined && example?.[f] !== undefined);
    if (add.length) {
      const pick = u.need.kind === 'needs' || u.need.kind === 'together' ? add : add.slice(0, 1);
      call = { ...call, ...Object.fromEntries(pick.map((f) => [f, example![f]])) };
      from.push(...pick);
      continue;
    }
    // Half of a pair that has no example for the other half is left out.
    const loses = u.need.kind === 'together' ? u.need.fields : u.fields;
    const gone = loses.filter((f) => call[f] !== undefined && f !== verb.opField);
    if (!gone.length) return undefined;
    left.push(...gone);
    call = Object.fromEntries(Object.entries(call).filter(([k]) => !gone.includes(k)));
  }
  return undefined;
}

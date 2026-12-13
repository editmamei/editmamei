/**
 * PhotoCraft's recorded actions: list them, or play one on the document. An action is a list of
 * PhotoCraft commands; before one plays, every step (and every action it plays in turn) is checked
 * against the commands the raw escape hatch may not run, so an action can't reach files, the app
 * or code that a direct call couldn't.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { DENIED_RAW, step } from './steps.js';

export interface ActionSet {
  name: string;
  actions: string[];
}

interface Listed {
  actions?: { name: string; steps?: number; set?: string | null }[];
  sets?: string[];
}

/** Actions with no set gather under this name, as list shows them. */
export const NO_SET = '(no set)';

export async function listActions(pc: PhotoCraftBackend): Promise<ActionSet[]> {
  const r = ((await pc.command('actions.list', {})) ?? {}) as Listed;
  const sets: ActionSet[] = (r.sets ?? []).map((name) => ({ name, actions: [] }));
  for (const a of r.actions ?? []) {
    const setName = a.set ?? NO_SET;
    let s = sets.find((x) => x.name === setName);
    if (!s) sets.push((s = { name: setName, actions: [] }));
    s.actions.push(a.name);
  }
  return sets;
}

/**
 * The commands the action at `index` would run that a direct call may not, through any action it
 * plays. An action played by name could be any action of that name, in any set, so every one of
 * them is checked. `path` holds the actions being checked above this one: only a real loop stops
 * the walk, never a second action that shares a name.
 */
async function deniedSteps(
  pc: PhotoCraftBackend,
  list: { name: string }[],
  index: number,
  path: number[] = []
): Promise<string[]> {
  if (path.length > 16) return ['actions nested more than 16 deep'];
  if (path.includes(index)) return [];
  const got = (await pc.command('actions.get', { action: index })) as {
    steps?: [string, Record<string, unknown> | undefined][];
  } | null;
  const denied: string[] = [];
  for (const [id, params] of got?.steps ?? []) {
    if (id !== 'actions.play') {
      if (DENIED_RAW.test(id)) denied.push(id);
      continue;
    }
    const inner = params?.action;
    const targets =
      typeof inner === 'number' && Number.isInteger(inner) && inner >= 0 && inner < list.length
        ? [inner]
        : typeof inner === 'string'
          ? list.flatMap((a, i) => (a.name === inner ? [i] : []))
          : [];
    if (!targets.length) {
      denied.push(`actions.play of ${JSON.stringify(inner)}`);
      continue;
    }
    for (const t of targets) denied.push(...(await deniedSteps(pc, list, t, [...path, index])));
  }
  return denied;
}

export interface Played {
  action: string;
  set: string;
  ran: number;
  failed?: { step: number; id: string; error: string };
}

/** Play `name` from `set` on document `index`, as one step back in History. */
export async function playAction(
  pc: PhotoCraftBackend,
  index: number,
  set: string,
  name: string
): Promise<Played> {
  await pc.editing(index);
  const r = ((await pc.command('actions.list', {})) ?? {}) as Listed;
  const list = r.actions ?? [];
  const at = list.findIndex((a) => a.name === name && (a.set ?? NO_SET) === set);
  if (at < 0) {
    const sets = await listActions(pc);
    const inSet = sets.find((s) => s.name === set);
    throw new PhotoCraftError(
      inSet
        ? `No action "${name}" in "${set}". Its actions: ${inSet.actions.join(', ') || 'none'}.`
        : `No action set "${set}". Sets: ${sets.map((s) => s.name).join(', ') || 'none'}.`,
      'bad_input'
    );
  }
  const denied = [...new Set(await deniedSteps(pc, list, at))];
  if (denied.length) {
    throw new PhotoCraftError(
      `"${name}" runs commands Editmamei does not run for you (${denied.join(', ')}): play it in PhotoCraft itself. Nothing was changed.`,
      'bad_input'
    );
  }
  const [out] = await pc.run(`Action: ${name}`, [step('actions.play', { action: at })]);
  const o = (out ?? {}) as { ran?: number; failed?: Played['failed'] };
  return { action: name, set, ran: Number(o.ran ?? 0), ...(o.failed ? { failed: o.failed } : {}) };
}

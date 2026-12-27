/**
 * place_image op=cut_out: one thing taken out of a file or another open photo and put in this one,
 * as a layer of its own whose mask can still be changed. The photo it comes from is only read: the
 * work happens in a temporary document, closed at the end. The editor selects the thing the way its
 * own select does, and the size and place come from here, so they mean the same in every editor.
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { ok, sc } from '../../adapters/util.js';
import { VerbError, type BesideCalls, type BindContext, type DocRef } from '../../types.js';

type Args = Record<string, unknown>;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Size {
  width: number;
  height: number;
}

/** What each editor does itself. */
export interface CutOutKit {
  /** The photo in `ctx.doc` as it looks, merged into a temporary document of its own. */
  copy(ctx: BindContext): Promise<DocRef>;
  /** The size of `ctx.doc`, and the box around what is selected in it. */
  measure(ctx: BindContext): Promise<Size & { box?: Box }>;
  /** `keep` of the temporary document, masked by its selection, as a new layer at `to` of `ctx.doc`. */
  put(
    ctx: BindContext,
    from: DocRef,
    how: { keep: Box; to: Box; name: string; group?: string }
  ): Promise<{ layer: string }>;
  /** Close the temporary document without saving. */
  close(ctx: BindContext): Promise<void>;
}

export type Side = 'left' | 'top' | 'right' | 'bottom';

export interface Plan {
  /** Where the visible thing goes, in pixels of this document. */
  at: Box;
  /** The part of its own photo that comes along: the thing and some room around it. */
  keep: Box;
  /** Where that part goes. */
  to: Box;
  scale: { x: number; y: number };
  /** The sides on which its own photo's edge cuts the thing off. */
  cutAt: Side[];
}

/** Room kept around the thing, as a share of its longer side: enough to widen the mask later. */
const ROOM = 0.08;
/** The widest or tallest a thing gets by itself, as a share of the canvas. */
const FITS = 0.95;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * Size and place. Left out, the thing is as tall in this photo as in its own, at the same spot,
 * shrunk to fit; a side cut off by its own photo's edge goes to the same edge here, where the
 * straight cut doesn't show.
 */
export function planCutOut(a: Args, from: Size, thing: Box, canvas: Size): Plan {
  // A pixel or two of slack: a selection rarely reaches the last row.
  const slack = Math.max(2, Math.round(Math.max(from.width, from.height) * 0.002));
  const cutAt: Side[] = [
    ...(thing.x <= slack ? (['left'] as const) : []),
    ...(thing.y <= slack ? (['top'] as const) : []),
    ...(thing.x + thing.width >= from.width - slack ? (['right'] as const) : []),
    ...(thing.y + thing.height >= from.height - slack ? (['bottom'] as const) : []),
  ];
  const w = a.width_px === undefined ? undefined : Number(a.width_px);
  const h = a.height_px === undefined ? undefined : Number(a.height_px);
  const pct = a.scale_percent === undefined ? undefined : Number(a.scale_percent) / 100;
  let sx: number;
  let sy: number;
  if (pct !== undefined) sx = sy = pct;
  else if (w !== undefined && h !== undefined) [sx, sy] = [w / thing.width, h / thing.height];
  else if (w !== undefined) sx = sy = w / thing.width;
  else if (h !== undefined) sx = sy = h / thing.height;
  else {
    sx = sy = Math.min(
      canvas.height / from.height,
      ((cutAt.includes('left') || cutAt.includes('right') ? 1 : FITS) * canvas.width) / thing.width,
      ((cutAt.includes('top') || cutAt.includes('bottom') ? 1 : FITS) * canvas.height) /
        thing.height
    );
  }
  const width = Math.max(1, Math.round(thing.width * sx));
  const height = Math.max(1, Math.round(thing.height * sy));
  let x: number;
  let y: number;
  if (Array.isArray(a.at)) [x, y] = [Math.round(Number(a.at[0])), Math.round(Number(a.at[1]))];
  else {
    const middle = ((thing.x + thing.width / 2) / from.width) * canvas.width;
    const foot = ((thing.y + thing.height) / from.height) * canvas.height;
    x = clamp(Math.round(middle - width / 2), 0, canvas.width - width);
    y = clamp(Math.round(foot - height), 0, canvas.height - height);
    if (cutAt.includes('left') !== cutAt.includes('right')) {
      x = cutAt.includes('left') ? 0 : canvas.width - width;
    }
    if (cutAt.includes('bottom')) y = canvas.height - height;
    else if (cutAt.includes('top')) y = 0;
  }
  const room = Math.ceil(Math.max(thing.width, thing.height) * ROOM);
  const left = Math.max(0, Math.floor(thing.x - room));
  const top = Math.max(0, Math.floor(thing.y - room));
  const keep = {
    x: left,
    y: top,
    width: Math.min(from.width, Math.ceil(thing.x + thing.width + room)) - left,
    height: Math.min(from.height, Math.ceil(thing.y + thing.height + room)) - top,
  };
  return {
    at: { x, y, width, height },
    keep,
    to: {
      x: Math.round(x - (thing.x - keep.x) * sx),
      y: Math.round(y - (thing.y - keep.y) * sy),
      width: Math.max(1, Math.round(keep.width * sx)),
      height: Math.max(1, Math.round(keep.height * sy)),
    },
    scale: { x: sx, y: sy },
    cutAt,
  };
}

/** The sides where the photo's straight edge would show: cut off there, and not at this canvas's edge. */
export function openCuts(plan: Plan, canvas: Size): Side[] {
  const { x, y, width, height } = plan.at;
  const hidden: Record<Side, boolean> = {
    left: x <= 1,
    top: y <= 1,
    right: x + width >= canvas.width - 1,
    bottom: y + height >= canvas.height - 1,
  };
  return plan.cutAt.filter((s) => !hidden[s]);
}

const SUBJECT = /^(the )?(main )?(subject|object|thing|foreground)$/i;

/** Select the thing in the temporary document; what had to be done differently comes back in words. */
async function pickThing(
  beside: BesideCalls,
  doc: DocRef,
  label: string,
  region: unknown
): Promise<string | undefined> {
  // A hard edge looks pasted on; a pixel of softness is what a photo has.
  const soft = { combine: 'replace', feather_px: 1 };
  const run = async (mode: string, a: Args) => {
    const r = await beside.run('select', mode, { ...a, ...soft }, doc);
    if (!r.isError) return;
    const said = r.content?.find((c) => c.type === 'text');
    throw new VerbError(said?.type === 'text' ? said.text : 'Nothing was found.', 'edit_failed');
  };
  if (region !== undefined) {
    await run('object', { region });
    return undefined;
  }
  let why: unknown;
  if (!SUBJECT.test(label.trim())) {
    try {
      await run('named_object', { label });
      return undefined;
    } catch (e) {
      why = e;
    }
  }
  try {
    await run('subject', {});
  } catch (e) {
    const said = (why ?? e) instanceof Error ? ((why ?? e) as Error).message : '';
    throw new VerbError(
      `Couldn’t find ${label} in that photo. ${said} Look at the photo and give region, a box around the thing in that photo’s pixels.`,
      'bad_input',
      { fields: ['region'] }
    );
  }
  return why === undefined
    ? undefined
    : `${label} wasn’t found by name, so the photo’s main subject was cut out. If the picture shows the wrong thing, undo, then give region: a box around it in its own photo.`;
}

/** The temporary document the thing is cut from. */
async function openSource(a: Args, beside: BesideCalls, kit: CutOutKit): Promise<DocRef> {
  if (a.from_document !== undefined) {
    const from = beside.parse(a.from_document);
    return kit.copy(await beside.at(from));
  }
  const before = await beside.open();
  const r = await beside.run('open_photo', 'default', { file_path: a.file_path });
  const id = sc(r).document;
  if (r.isError || typeof id !== 'string') {
    const said = r.content?.find((c) => c.type === 'text');
    throw new VerbError(
      said?.type === 'text' ? said.text : 'The photo could not be opened.',
      'edit_failed'
    );
  }
  const opened = beside.parse(id);
  // Open already: that one is the person's own document, so only a copy of it is worked on.
  return before.includes(opened.id) ? kit.copy(await beside.at(opened)) : opened;
}

/** Fields that say the same thing twice, or a photo that isn't named. */
function checkFields(a: Args): void {
  const refuse = (text: string, fields: string[]) => {
    throw new VerbError(text, 'bad_input', { fields });
  };
  if (a.from_document === undefined && a.file_path === undefined) {
    refuse('Which photo does it come from? Give from_document or file_path.', [
      'from_document',
      'file_path',
    ]);
  }
  if (a.from_document !== undefined && a.file_path !== undefined) {
    refuse('Give from_document or file_path, one of the two.', ['file_path']);
  }
  const sized = ['width_px', 'height_px'].filter((f) => a[f] !== undefined);
  if (a.scale_percent !== undefined && sized.length) {
    refuse(`Give scale_percent or ${sized.join(' and ')}, not both.`, sized);
  }
}

export async function placeCutOut(a: Args, ctx: BindContext, kit: CutOutKit): Promise<ToolResult> {
  checkFields(a);
  const { beside, doc } = ctx;
  if (!beside || !doc) throw new VerbError('No photo to put it in.', 'no_document');
  const label = String(a.label ?? 'subject');
  const canvas = await kit.measure(ctx);
  const source = await openSource(a, beside, kit);
  const there = await beside.at(source);
  let plan: Plan;
  let made: { layer: string };
  let note: string | undefined;
  try {
    note = await pickThing(beside, source, label, a.region);
    const { box, ...size } = await kit.measure(await beside.at(source));
    if (!box) {
      throw new VerbError(
        `Nothing was found to cut out. Look at the photo and give region, a box around the thing in that photo’s pixels.`,
        'bad_input',
        { fields: ['region'] }
      );
    }
    plan = planCutOut(a, size, box, canvas);
    const name = typeof a.name === 'string' ? a.name : label[0]!.toUpperCase() + label.slice(1);
    made = await kit.put(await beside.at(doc), source, {
      keep: plan.keep,
      to: plan.to,
      name,
      ...(typeof a.group === 'string' ? { group: a.group } : {}),
    });
  } finally {
    await kit.close(there).catch(() => undefined);
    await beside.at(doc).catch(() => undefined);
  }
  const open = openCuts(plan, canvas);
  const warning = [
    ...(note ? [note] : []),
    ...(open.length
      ? [
          `Its own photo cuts it off at the ${open.join(' and ')}, which shows as a straight edge here. Move that side to the edge of the canvas, or behind something.`,
        ]
      : []),
  ].join(' ');
  const { at, scale } = plan;
  return ok(
    `Cut out ${label} and placed it as "${made.layer}", ${at.width} x ${at.height} px at [${at.x}, ${at.y}]. Its mask can still be changed.${warning ? ` ${warning}` : ''}`,
    {
      layer: made.layer,
      bounds: at,
      scale_percent: Math.round(scale.x * 1000) / 10,
      ...(plan.cutAt.length ? { cut_off_at: plan.cutAt } : {}),
      ...(warning ? { warning } : {}),
    }
  );
}

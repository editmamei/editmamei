/**
 * place_image op=cut_out: one thing taken out of a file or another open photo and put in this one,
 * as a layer of its own whose mask can still be changed. The photo it comes from is only read: the
 * work happens in a temporary document, closed at the end. The editor selects the thing the way its
 * own select does, and the size and place come from here, so they mean the same in every editor.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ToolResult } from '../../../core/tool-registry.js';
import { TempDir } from '../../../utils/temp.js';
import { encodePng } from '../../reference/image.js';
import { ok, sc } from '../../adapters/util.js';
import { prefixOf } from '../../editors.js';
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
  /**
   * The photo in `ctx.doc` as it looks, merged into a temporary document of its own, where the same
   * part is selected when `selected`.
   */
  copy(ctx: BindContext, selected: boolean): Promise<DocRef>;
  /**
   * The size of `ctx.doc`, and the box around what is selected in it, or around the part of that
   * inside `strip`. The selection stays as it is.
   */
  measure(ctx: BindContext, strip?: Box): Promise<Size & { box?: Box }>;
  /** `keep` of the temporary document, masked by its selection, as a new layer at `to` of `ctx.doc`. */
  put(
    ctx: BindContext,
    from: DocRef,
    how: { keep: Box; to: Box; name: string; group?: string }
  ): Promise<{ layer: string }>;
  /** Whether select finds a thing's own outline here. Left out: it does. */
  findsThings?(): boolean;
  /** A file of this name where the editor may read it. Left out: a temporary folder will do. */
  fileFor?(name: string): string;
  /** Where undo counts more than a call's last change: the steps of `work` as one. */
  together?<T>(work: () => Promise<T>): Promise<T>;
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

/** The part of the thing, from its lowest point up, that stands on the ground. */
const FOOT = 0.15;
/** How dark the shadow is at first, in percent. */
const SHADE = 70;

/** Where the shadow goes: wider than the foot, as its edge fades out, and mostly behind it. */
export function shadowBox(foot: { x: number; width: number }, ground: number): Box {
  const width = Math.max(4, Math.round(foot.width * 1.3));
  const height = Math.max(4, Math.round(width * 0.22));
  return {
    x: Math.round(foot.x + foot.width / 2 - width / 2),
    y: Math.round(ground - height * 0.68),
    width,
    height,
  };
}

/** A black oval that fades out to its edge, to be stretched to size. */
export function shadowPicture(side = 256): Buffer {
  const data = new Uint8ClampedArray(side * side * 4);
  const half = side / 2;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const out = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
      const t = clamp((1 - out) / 0.75, 0, 1);
      data[(y * side + x) * 4 + 3] = Math.round(255 * t * t * (3 - 2 * t));
    }
  }
  return encodePng({ width: side, height: side, data });
}

/** Take a shadow back off `doc`. One that stays is named in `left`, as a sentence. */
async function takeBack(
  beside: BesideCalls,
  doc: DocRef,
  layer: string,
  left: string[]
): Promise<void> {
  const r = await beside.run('layer', 'delete', { layer }, doc).catch(() => undefined);
  if (!r || r.isError) {
    left.push(`The shadow layer "${layer}" could not be removed: delete it in the photo.`);
  }
}

/**
 * The shadow as a layer of its own on top of `doc`, for the thing to go above. Its name is one no
 * other layer has, so that what is set, or taken back, is never another cut-out's shadow.
 */
async function placeShadow(
  beside: BesideCalls,
  kit: CutOutKit,
  doc: DocRef,
  box: Box,
  name: string,
  group: unknown,
  left: string[]
): Promise<string> {
  const said = async (verb: string, op: string, a: Args) => {
    const r = await beside.run(verb, op, a, doc);
    if (!r.isError) return sc(r);
    const text = r.content?.find((c) => c.type === 'text');
    throw new VerbError(
      text?.type === 'text' ? text.text : 'The shadow could not be made.',
      'edit_failed'
    );
  };
  const own = kit.fileFor?.(`shadow-${randomUUID()}.png`);
  const dir = own ? undefined : await TempDir.create('editmamei-shadow-');
  const file = own ?? dir!.path('shadow.png');
  const unique = `${name} ${randomUUID().slice(0, 8)}`;
  let layer = unique;
  let made = false;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, shadowPicture());
    const placed = await said('place_image', 'file', {
      file_path: file,
      at: [box.x, box.y],
      width_px: box.width,
      height_px: box.height,
      name: unique,
      ...(group === undefined ? {} : { group }),
    });
    made = true;
    if (typeof placed.layer === 'string') layer = placed.layer;
    await said('layer', 'set', { layer, opacity: SHADE });
    return layer;
  } catch (e) {
    // Placing it failed: there is often nothing to take back, which is no news.
    await takeBack(beside, doc, layer, made ? left : []);
    throw e;
  } finally {
    await (dir ? dir.cleanup() : rm(file, { force: true }));
  }
}

const SUBJECT = /^(the )?(main )?(subject|object|thing|foreground)$/i;

/**
 * Select the thing in the temporary document. What had to be done differently comes back in words,
 * with what the thing is when the editor says so for one that was not named.
 */
async function pickThing(
  beside: BesideCalls,
  doc: DocRef,
  kit: CutOutKit,
  label: string,
  region: Box | undefined
): Promise<{ note?: string; is?: string }> {
  if (kit.findsThings?.() === false) {
    throw new VerbError(
      `${label} can’t be cut out by itself here: this install has no model that finds a thing’s outline. Select it in its own photo (select mode=polygon or color_range), then call this again with that photo as from_document: what is selected there is what gets cut out.`,
      'not_on_this_host',
      { fields: ['from_document'] }
    );
  }
  // A hard edge looks pasted on; a pixel of softness is what a photo has.
  const soft = { combine: 'replace', feather_px: 1 };
  const run = async (mode: string, a: Args) => {
    const r = await beside.run('select', mode, { ...a, ...soft }, doc);
    if (!r.isError) return (sc(r).found as { label?: unknown } | undefined)?.label;
    const said = r.content?.find((c) => c.type === 'text');
    throw new VerbError(said?.type === 'text' ? said.text : 'Nothing was found.', 'edit_failed');
  };
  if (region !== undefined) {
    await run('object', { region });
    return {};
  }
  let why: unknown;
  if (!SUBJECT.test(label.trim())) {
    try {
      await run('named_object', { label });
      return {};
    } catch (e) {
      why = e;
    }
  }
  let is: string | undefined;
  try {
    const found = await run('subject', {});
    if (typeof found === 'string') is = found;
  } catch (e) {
    const said = (why ?? e) instanceof Error ? ((why ?? e) as Error).message : '';
    throw new VerbError(
      `Couldn’t find ${label} in that photo. ${said} Look at the photo and give region, a box around the thing in that photo’s pixels.`,
      'bad_input',
      { fields: ['region'] }
    );
  }
  if (why === undefined) return { is };
  return {
    is,
    note: `${label} wasn’t found by name, so the photo’s main subject${is ? ` (${is})` : ''} was cut out. If the picture shows the wrong thing, delete what was placed and call this again with region: a box around it in its own photo.`,
  };
}

const area = (b: Size) => b.width * b.height;

/**
 * Whether what is selected in the thing's own photo is what to cut out: something smaller than the
 * photo, and not away from `region`, the box that says where the thing is.
 */
export function meansSelection(box: Box | undefined, photo: Size, region?: Box): box is Box {
  if (!box || area(box) >= area(photo) * 0.98) return false;
  if (!region) return true;
  const over = (p: 'x' | 'y', s: 'width' | 'height') =>
    Math.max(0, Math.min(box[p] + box[s], region[p] + region[s]) - Math.max(box[p], region[p]));
  return over('x', 'width') * over('y', 'height') >= Math.min(area(box), area(region)) / 2;
}

/** Whether the selection fills its box at the top and the bottom: drawn as a rectangle. */
async function isRectangle(ctx: BindContext, kit: CutOutKit, box: Box): Promise<boolean> {
  const height = Math.max(1, Math.round(box.height * 0.03));
  for (const y of [box.y, box.y + box.height - height]) {
    const { box: part } = await kit.measure(ctx, { ...box, y, height });
    if (!part || part.width < box.width * 0.95) return false;
  }
  return true;
}

interface Source {
  doc: DocRef;
  /** The box of what the person's photo has selected, and the copy too. */
  selected?: Box;
}

/** The temporary document the thing is cut from. */
async function openSource(
  a: Args,
  beside: BesideCalls,
  kit: CutOutKit,
  into: DocRef
): Promise<Source> {
  const copyOf = async (own: DocRef): Promise<Source> => {
    const { box, ...photo } = await kit.measure(await beside.at(own));
    const use = meansSelection(box, photo, a.region as Box | undefined);
    const doc = await kit.copy(await beside.at(own), use);
    return { doc, ...(use ? { selected: box } : {}) };
  };
  if (a.from_document !== undefined) return copyOf(beside.parse(a.from_document));
  const before = await beside.open();
  const r = await beside.run('open_photo', 'default', {
    file_path: a.file_path,
    // Photoshop would write its raw settings beside the photo.
    ...(into.editor === 'photoshop' ? { raw_setup: false } : {}),
  });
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
  return before.includes(opened.id) ? copyOf(opened) : { doc: opened };
}

/** Where the shadow goes in this photo, from the thing's foot in the temporary document. */
async function groundUnder(
  ctx: BindContext,
  kit: CutOutKit,
  thing: Box,
  plan: Plan
): Promise<Box | undefined> {
  const height = Math.max(1, Math.ceil(thing.height * FOOT));
  const strip = { ...thing, y: thing.y + thing.height - height, height };
  const { box: foot = strip } = await kit.measure(ctx, strip);
  return shadowBox(
    { x: plan.at.x + (foot.x - thing.x) * plan.scale.x, width: foot.width * plan.scale.x },
    plan.at.y + plan.at.height
  );
}

/**
 * The photo last worked on is where a call that names no document goes, and it may be the very one
 * the thing comes from, which is only read. Not every editor can say which file an open photo was
 * read from, so a file never goes into a photo the call didn't name. A call that names both means
 * what it says.
 */
function checkTarget(a: Args, ctx: BindContext, doc: DocRef, beside: BesideCalls): void {
  if (!ctx.documentAssumed) return;
  const here = `${ctx.editor?.prefix ?? doc.editor}:${doc.id}`;
  const refuse = (text: string) => {
    throw new VerbError(text, 'no_document', { fields: ['document'] });
  };
  if (a.from_document === undefined) {
    refuse(
      `Say which photo it goes into with document. The one last used is ${here}: check that it is not the photo the thing comes from.`
    );
  }
  const from = beside.parse(a.from_document);
  if (from.id === doc.id && from.editor === doc.editor) {
    refuse('That is the photo the thing comes from. Say which photo it goes into with document.');
  }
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
  checkTarget(a, ctx, doc, beside);
  const label = String(a.label ?? 'subject');
  const canvas = await kit.measure(ctx);
  const { doc: source, selected } = await openSource(a, beside, kit, doc);
  let plan: Plan;
  let made: { layer: string };
  let shadow: string | undefined;
  let note: string | undefined;
  let is: string | undefined;
  let asSelected: boolean;
  // What could not be cleaned up, a sentence each.
  const left: string[] = [];
  const cleanUp = async () => {
    try {
      await kit.close(await beside.at(source));
    } catch {
      const id = `${ctx.editor?.prefix ?? prefixOf(source.editor)}:${source.id}`;
      left.push(
        `The temporary document (${id}) could not be closed and may still be open: close it without saving.`
      );
    }
    await beside.at(doc).catch(() => undefined);
  };
  try {
    const there = await beside.at(source);
    // A rectangle drawn around the thing says where it is, not what it is.
    asSelected = !!selected && !(await isRectangle(there, kit, selected));
    if (asSelected) {
      const r = await beside.run('modify_selection', 'feather', { px: 1 }, source);
      if (r.isError) throw new VerbError('The selection could not be used.', 'edit_failed');
    } else {
      const region = (a.region as Box | undefined) ?? selected;
      ({ note, is } = await pickThing(beside, source, kit, label, region));
    }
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
    // Cut off at the bottom by its own photo, it stands on nothing.
    const ground =
      a.shadow === true && !plan.cutAt.includes('bottom')
        ? await groundUnder(await beside.at(source), kit, box, plan)
        : undefined;
    const put = async () => {
      if (ground)
        shadow = await placeShadow(beside, kit, doc, ground, `${name} shadow`, a.group, left);
      try {
        const placed = await kit.put(await beside.at(doc), source, {
          keep: plan.keep,
          to: plan.to,
          name,
          ...(typeof a.group === 'string' ? { group: a.group } : {}),
        });
        if (shadow) {
          const to = `${name} shadow`;
          const r = await beside
            .run('layer', 'set', { layer: shadow, name: to }, doc)
            .catch(() => undefined);
          // A name that is taken can come back with a number.
          const { layer: named, name: called } = r ? sc(r) : {};
          if (r && !r.isError) shadow = String(named ?? called ?? to);
        }
        return placed;
      } catch (e) {
        if (shadow) await takeBack(beside, doc, shadow, left);
        throw e;
      }
    };
    made = await (kit.together ? kit.together(put) : put());
  } catch (e) {
    await cleanUp();
    if (left.length && e instanceof Error) e.message = [e.message, ...left].join(' ');
    throw e;
  }
  await cleanUp();
  const open = openCuts(plan, canvas);
  const warning = [
    ...(note ? [note] : []),
    ...(a.shadow === true && !shadow
      ? ['It has no shadow: its own photo cuts it off at the bottom, so it stands on nothing.']
      : []),
    ...(open.length
      ? [
          `Its own photo cuts it off at the ${open.join(' and ')}, which shows as a straight edge here. Move that side to the edge of the canvas, or behind something.`,
        ]
      : []),
    ...left,
  ].join(' ');
  const { at, scale } = plan;
  return ok(
    `Cut out ${asSelected ? 'what was selected in that photo' : is && !note ? `${label} (${is})` : label} and placed it as "${made.layer}", ${at.width} x ${at.height} px at [${at.x}, ${at.y}]. Its mask can still be changed.${shadow ? ` "${shadow}" is a layer of its own, right under it. To move or resize both, delete both and call this again with at and height_px.` : ''}${warning ? ` ${warning}` : ''}`,
    {
      layer: made.layer,
      ...(is ? { found: is } : {}),
      ...(shadow ? { shadow_layer: shadow } : {}),
      bounds: at,
      scale_percent: Math.round(scale.x * 1000) / 10,
      ...(plan.cutAt.length ? { cut_off_at: plan.cutAt } : {}),
      ...(warning ? { warning } : {}),
    }
  );
}

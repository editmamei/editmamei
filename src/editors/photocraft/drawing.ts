/**
 * text, shape and path in PhotoCraft: type layers (sized in pixels through the document's
 * resolution, fonts resolved against what PhotoCraft has installed), live shape layers, and
 * saved paths.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { boxOf, makeRoom, requireFittable } from './fit-text.js';
import { readActive } from './inspect.js';
import { findLayer, layerState, pick } from './layers.js';
import { layers, step, transform, type Point, type Step } from './steps.js';

// ── fonts ───────────────────────────────────────────────────────────────────

export interface Font {
  font: string;
  fontStyle?: string;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();

export interface Face {
  style: string;
  postscriptName?: string;
  italic?: boolean;
  /** A variable font's axes: tag, lowest, default and highest value. */
  axes?: Array<[string, number, number, number]>;
}

/** The weight names, each with its value on a variable font's weight axis. */
const WEIGHTS: ReadonlyArray<[string, number]> = [
  ['Thin', 100],
  ['ExtraLight', 200],
  ['Light', 300],
  ['Regular', 400],
  ['Medium', 500],
  ['SemiBold', 600],
  ['Bold', 700],
  ['ExtraBold', 800],
  ['Black', 900],
];

/**
 * The styles a family has: the faces PhotoCraft lists, then the named weights its variable faces
 * reach. PhotoCraft lists a variable font as one face for each slant and draws every named weight
 * it covers. Beside a fixed face of the same slant it draws some of those weights from the fixed
 * one, so there only the listed faces count, which it draws as they are. It reports neither that
 * nor an unknown style, which comes out as Regular: a style is offered only when it is what is drawn.
 */
export function stylesOf(faces: Face[]): string[] {
  const styles = faces.map((f) => f.style);
  const has = new Set(styles.map(styleKey));
  const weightAxis = (f: Face) =>
    Array.isArray(f.axes) ? f.axes.find((axis) => axis?.[0] === 'wght') : undefined;
  for (const f of faces) {
    const range = weightAxis(f);
    const slant = f.italic === true;
    if (!range || faces.some((o) => !weightAxis(o) && (o.italic === true) === slant)) continue;
    for (const [name, weight] of WEIGHTS) {
      if (!(weight >= range[1] && weight <= range[3])) continue;
      const style = !slant ? name : name === 'Regular' ? 'Italic' : `${name} Italic`;
      if (!has.has(styleKey(style))) styles.push(style);
    }
  }
  return [...new Set(styles)];
}

const letters = (s: string) => norm(s).replace(/ /g, '');

/** A style with one word for its slant: "Bold Oblique" and "BoldItalic" are the same. */
const slantKey = (s: string) =>
  letters(s)
    .replace('oblique', 'italic')
    .replace('normal', 'regular')
    .replace('regularitalic', 'italic');

/** One spelling per style: "Semi Bold", "semibold" and "Demi-Bold" are the same. */
const styleKey = (s: string) =>
  slantKey(s)
    .replace('demi', 'semi')
    .replace(/ultra(?=light|bold)/, 'extra')
    .replace('heavy', 'black');

/**
 * The style `want` names, by the closest spelling. A family can hold both of two names for one
 * weight ("Heavy" and "Black") as faces of their own, so those count as one only at the end.
 */
const styleNamed = (styles: string[], want: string): string | undefined => {
  for (const key of [letters, slantKey, styleKey]) {
    const named = styles.find((s) => key(s) === key(want));
    if (named) return named;
  }
  return undefined;
};

/**
 * A font name as PhotoCraft's family and style: "Arial" or "Arial Bold" (any case), or a
 * PostScript name ("Arial-BoldMT"). A name that matches nothing is refused with the closest.
 */
export async function resolveFont(pc: PhotoCraftBackend, name: string): Promise<Font> {
  const families = (await pc.command<{ families?: string[] }>('type.fonts', {}))?.families ?? [];
  const want = norm(name);
  const family = families
    .filter((f) => want === norm(f) || want.startsWith(norm(f) + ' '))
    .sort((a, b) => b.length - a.length)[0];
  if (family) {
    const style = want.slice(norm(family).length).trim();
    if (!style) return { font: family };
    const faces = await facesOf(pc, family);
    const ps = name.replace(/[\s_]/g, '').toLowerCase();
    const face =
      faces.find((f) => norm(f.style) === style) ??
      faces.find((f) => f.postscriptName?.toLowerCase() === ps);
    if (face) return { font: family, fontStyle: face.style };
    const styles = stylesOf(faces);
    const named = styleNamed(styles, style);
    if (named) return { font: family, fontStyle: named };
    throw noStyle(family, style, styles);
  }
  // A PostScript name: the face that has it, in a family whose name starts it.
  const ps = name.replace(/[\s_]/g, '');
  for (const f of families.filter((x) =>
    ps.toLowerCase().startsWith(x.replace(/\s/g, '').toLowerCase().slice(0, 4))
  )) {
    const face = (await facesOf(pc, f)).find(
      (x) => x.postscriptName?.toLowerCase() === ps.toLowerCase()
    );
    if (face) return { font: f, fontStyle: face.style };
  }
  // No face lists the PostScript name of a variable font's other weights: family, hyphen, style.
  const joinedName = (f: string) => f.replace(/\s/g, '').toLowerCase() + '-';
  const joined = families
    .filter((f) => ps.toLowerCase().startsWith(joinedName(f)))
    .sort((a, b) => b.length - a.length)[0];
  if (joined) {
    const style = ps.slice(joinedName(joined).length);
    const styles = stylesOf(await facesOf(pc, joined));
    const named = styleNamed(styles, style);
    if (named) return { font: joined, fontStyle: named };
    throw noStyle(joined, style, styles);
  }
  throw new PhotoCraftError(
    `No font named "${name}" in PhotoCraft. Closest: ${closest(families, name).join(', ')}.`,
    'bad_input'
  );
}

const noStyle = (family: string, style: string, styles: string[]) =>
  new PhotoCraftError(
    `${family} has no "${style}" style in PhotoCraft. Its styles: ${styles.join(', ')}.`,
    'bad_input'
  );

export async function facesOf(pc: PhotoCraftBackend, family: string): Promise<Face[]> {
  return (await pc.command<{ faces?: Face[] }>('type.fonts', { family }))?.faces ?? [];
}

/** The few names nearest `name`: shared words first, then shared letters. */
function closest(names: string[], name: string): string[] {
  const words = norm(name).split(' ');
  const score = (n: string) => {
    const w = norm(n).split(' ');
    const shared = words.filter((x) => w.includes(x)).length * 10;
    const prefix = [...norm(n)].findIndex((ch, i) => norm(name)[i] !== ch);
    return shared + (prefix < 0 ? norm(n).length : prefix);
  };
  return [...names].sort((a, b) => score(b) - score(a)).slice(0, 5);
}

// ── text ────────────────────────────────────────────────────────────────────

export interface TextStyle {
  font?: Font;
  /** Pixels; converted to points with the document's resolution. */
  sizePx?: number;
  color?: string;
  align?: 'left' | 'center' | 'right' | 'justify';
}

export interface Warp {
  style: string;
  bend?: number;
}

async function ptPerPx(pc: PhotoCraftBackend): Promise<number> {
  const d = (await readActive(pc)) as { resolution?: number };
  return 72 / (Number(d.resolution) || 72);
}

function styleParams(s: TextStyle, k: number): Record<string, unknown> {
  return {
    ...(s.font
      ? { font: s.font.font, ...(s.font.fontStyle ? { fontStyle: s.font.fontStyle } : {}) }
      : {}),
    ...(s.sizePx !== undefined ? { size: s.sizePx * k } : {}),
    ...(s.color !== undefined ? { color: s.color } : {}),
    ...(s.align !== undefined ? { align: s.align } : {}),
  };
}

const warpStep = (layer: number, w: Warp) =>
  step('type.warpText', {
    layer,
    style: w.style.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()),
    ...(w.bend !== undefined ? { bend: w.bend } : {}),
  });

/** The size of new text when none is given, as the text verb says. */
const DEFAULT_TEXT_PX = 48;

/**
 * A new type layer whose top-left corner is at `at`: point text grows to fit its words; a box
 * (width, and height or down to the canvas bottom) wraps them.
 */
export async function createText(
  pc: PhotoCraftBackend,
  index: number,
  text: string,
  at: Point,
  style: TextStyle,
  box?: { width: number; height?: number },
  warp?: Warp
): Promise<{ id: number; name: string; bounds: number[] | null }> {
  await pc.editing(index);
  const k = await ptPerPx(pc);
  const d = await readActive(pc);
  const sizePx = style.sizePx ?? DEFAULT_TEXT_PX;
  const params = {
    text,
    ...styleParams({ ...style, sizePx }, k),
    ...(box
      ? {
          x: at[0],
          y: at[1],
          box: [at[0], at[1], box.width, box.height ?? Math.max(1, Number(d.height) - at[1])],
        }
      : // Point text sits on its baseline: start a line below, then move it into place.
        { x: at[0], y: at[1] + sizePx }),
  };
  return pc.verbCall(async () => {
    const [r] = await pc.run('Add text', [step('type.create', params)]);
    const made = r as { layer?: number; bounds?: number[] } | null;
    if (made?.layer === undefined) {
      throw new PhotoCraftError('PhotoCraft made no type layer.', 'command_failed');
    }
    // Warp first: it changes the box the move lines up.
    if (warp) await pc.run('Warp text', [warpStep(made.layer, warp)]);
    const bounds = warp
      ? (await layerState(pc)).all.find((x) => x.id === made.layer)?.bounds
      : made.bounds;
    if (!box && bounds) {
      await pc.run('Place text', [
        transform.translate(made.layer, at[0] - bounds[0], at[1] - bounds[1]),
      ]);
    }
    const l = (await layerState(pc)).all.find((x) => x.id === made.layer);
    return { id: made.layer, name: l?.name ?? text, bounds: l?.bounds ?? null };
  });
}

/** Change a type layer's words, style, box or warp; what is left out stays. */
export async function setText(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  change: {
    text?: string;
    style: TextStyle;
    box?: { width: number; height?: number };
    warp?: Warp;
    /** The text will be shrunk to its box: refuse, before any change, text that can't be. */
    fit?: boolean;
  }
): Promise<{
  id: number;
  name: string;
  bounds: number[] | null;
  /** What was done so that all of the text shows. */
  grew?: string;
  /** Said when part of the text doesn't show, or none of it. */
  cutOff?: string;
}> {
  const l = await findLayer(pc, index, layerName);
  if (l.kind !== 'Type') {
    throw new PhotoCraftError(`${l.name} is not a text layer.`, 'bad_input');
  }
  if (change.fit) await requireFittable(pc, l.id, change.style.sizePx);
  const k = await ptPerPx(pc);
  const styled = styleParams(change.style, k);
  // Re-boxed, text that has a box keeps its corner, and its height when none is given: its ink
  // starts elsewhere (centered words) and is shorter than its lines.
  const b = l.bounds ?? [0, 0, 0, 0];
  const had = change.box ? await boxOf(pc, l.id) : undefined;
  const corner = had?.corner ?? [b[0], b[1]];
  const steps: Step[] = [
    ...(change.text !== undefined || change.box
      ? [
          step('type.edit', {
            layer: l.id,
            ...(change.text !== undefined ? { text: change.text } : {}),
            ...(change.box
              ? {
                  box: [
                    ...corner,
                    change.box.width,
                    change.box.height ?? had?.height ?? Math.max(1, b[3]),
                  ],
                }
              : {}),
          }),
        ]
      : []),
    ...(Object.keys(styled).length ? [step('type.setStyle', { layer: l.id, ...styled })] : []),
    ...(change.warp ? [warpStep(l.id, change.warp)] : []),
  ];
  if (!steps.length)
    throw new PhotoCraftError('Nothing to change: give text, a style, box or warp.', 'bad_input');
  await pc.run('Edit text', steps);
  const { font, sizePx } = change.style;
  const mayOverflow = [change.text, change.box, font, sizePx].some((v) => v !== undefined);
  const room =
    change.fit || !mayOverflow
      ? undefined
      : await makeRoom(pc, l.id, change.box?.height === undefined, async () =>
          Number((await readActive(pc)).height)
        );
  const after = (await layerState(pc)).all.find((x) => x.id === l.id);
  return {
    id: l.id,
    name: after?.name ?? l.name,
    bounds: after?.bounds ?? null,
    ...(room === 'grown'
      ? { grew: 'Its box was too low for the text, so the box is taller now.' }
      : {}),
    ...(room === 'cut off'
      ? {
          cutOff:
            'The text does NOT fit its box, so some or all of it does not show: give a larger box, a smaller size_px, or fit true.',
        }
      : {}),
  };
}

// ── shape ───────────────────────────────────────────────────────────────────

/** A new shape layer above the selected one, moved into `group` when one is named. */
export async function createShape(
  pc: PhotoCraftBackend,
  index: number,
  params: Record<string, unknown>,
  group?: string
): Promise<{ name: string; bounds: number[] | null }> {
  await pc.editing(index);
  const s = await layerState(pc);
  const g = group !== undefined ? pick(s.all, s.active, group) : undefined;
  if (g && !g.group)
    throw new PhotoCraftError(`${g.name} is not a group. Nothing was changed.`, 'bad_input');
  return pc.verbCall(async () => {
    const [r] = await pc.run('Add shape', [step('shape.create', params)]);
    const made = (r as { layer?: number } | null)?.layer;
    if (made === undefined)
      throw new PhotoCraftError('PhotoCraft made no shape layer.', 'command_failed');
    if (g) await pc.run('Move shape', [layers.moveTo(made, g.id, 'into')]);
    const l = (await layerState(pc)).all.find((x) => x.id === made);
    return { name: l?.name ?? '', bounds: l?.bounds ?? null };
  });
}

// ── path ────────────────────────────────────────────────────────────────────

interface PathList {
  paths?: Array<{ name: string }>;
  workPath?: unknown;
  clippingPath?: unknown;
}

export async function listPaths(
  pc: PhotoCraftBackend,
  index: number
): Promise<{ names: string[]; work: boolean; clipping: string | null }> {
  await pc.editing(index);
  const r = (await pc.command<PathList>('path.list', {})) ?? {};
  const clip = r.clippingPath as { name?: string } | string | null | undefined;
  return {
    names: (r.paths ?? []).map((p) => p.name),
    work: Boolean(r.workPath),
    clipping: typeof clip === 'string' ? clip : (clip?.name ?? null),
  };
}

/** A path by name, or the work path; refused when there is none. */
async function pathNamed(pc: PhotoCraftBackend, index: number, name?: string): Promise<string> {
  const l = await listPaths(pc, index);
  if (name === undefined) {
    if (!l.work) {
      throw new PhotoCraftError(
        `There is no work path: name a saved path (${l.names.join(', ') || 'there are none'}).`,
        'bad_input'
      );
    }
    return 'work';
  }
  if (!l.names.includes(name)) {
    throw new PhotoCraftError(
      `No path named "${name}". Paths: ${l.names.join(', ') || 'none'}.`,
      'bad_input'
    );
  }
  return name;
}

export interface Knot {
  anchor: Point;
  in?: Point;
  out?: Point;
}

export async function createPath(
  pc: PhotoCraftBackend,
  index: number,
  name: string,
  knots: Knot[],
  closed: boolean
): Promise<void> {
  await pc.editing(index);
  const path = {
    subpaths: [
      {
        closed,
        knots: knots.map((k) =>
          k.in || k.out
            ? {
                anchor: k.anchor,
                in: k.in ?? k.anchor,
                out: k.out ?? k.anchor,
                smooth: Boolean(k.in && k.out),
              }
            : k.anchor
        ),
      },
    ],
  };
  await pc.run('New path', [step('path.set', { name, path })]);
}

export async function pathFromSelection(
  pc: PhotoCraftBackend,
  index: number,
  name: string | undefined,
  tolerance?: number
): Promise<string> {
  await pc.editing(index);
  const d = await readActive(pc);
  if (!d.hasSelection) throw new PhotoCraftError('Nothing is selected to trace.', 'bad_input');
  await pc.run('Make work path', [
    step('select.toWorkPath', { tolerance }),
    ...(name !== undefined ? [step('path.rename', { name: 'work', to: name })] : []),
  ]);
  return name ?? 'work';
}

export async function pathToSelection(
  pc: PhotoCraftBackend,
  index: number,
  name: string | undefined,
  o: { mode?: string; feather?: number; antiAlias?: boolean }
): Promise<void> {
  const n = await pathNamed(pc, index, name);
  await pc.run('Make selection', [step('path.toSelection', { name: n, ...o })]);
}

/**
 * Stroke or fill a path: on `layerName` itself (in place, a pixel layer) or on a new layer above
 * it.
 */
export async function paintPath(
  pc: PhotoCraftBackend,
  index: number,
  how: 'stroke' | 'fill',
  name: string | undefined,
  layerName: string | undefined,
  inPlace: boolean,
  params: Record<string, unknown>
): Promise<string> {
  const n = await pathNamed(pc, index, name);
  const l = await findLayer(pc, index, layerName);
  if (inPlace && l.kind !== 'Pixel') {
    throw new PhotoCraftError(
      `${l.name} is not a pixel layer: leave in_place out to paint on a new layer.`,
      'bad_input'
    );
  }
  return pc.verbCall(async () => {
    let target = l.id;
    if (!inPlace) {
      const made = await pc.run('New layer', [
        layers.target(l.id),
        layers.create({
          name: `${how === 'stroke' ? 'Stroke' : 'Fill'} ${n === 'work' ? 'path' : n}`,
        }),
      ]);
      const id = (made[1] as { layer?: number } | null)?.layer;
      if (id === undefined)
        throw new PhotoCraftError('PhotoCraft made no layer.', 'command_failed');
      target = id;
    }
    await pc.run(how === 'stroke' ? 'Stroke path' : 'Fill path', [
      step(`path.${how}`, { name: n, layer: target, ...params }),
    ]);
    return (await layerState(pc)).all.find((x) => x.id === target)?.name ?? l.name;
  });
}

export async function clipPath(
  pc: PhotoCraftBackend,
  index: number,
  name: string,
  flatness?: number
): Promise<void> {
  const n = await pathNamed(pc, index, name);
  if (n === 'work') throw new PhotoCraftError('A clipping path must be a saved path.', 'bad_input');
  await pc.run('Clipping path', [step('path.clippingPath.set', { name: n, flatness })]);
}

export async function deletePath(
  pc: PhotoCraftBackend,
  index: number,
  name?: string
): Promise<string> {
  const n = await pathNamed(pc, index, name);
  await pc.run('Delete path', [step('path.delete', { name: n })]);
  return n;
}

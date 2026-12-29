/**
 * The PhotoCraft step builder: PhotoCraft's "script" is an ordered list of engine commands, each
 * `{id, params}`, run by the backend as one unit (`PhotoCraftBackend.run`). Every command the
 * engine sends is built here, so tests/editors/photocraft-contract.test.ts can check each id and
 * parameter name against the catalogue saved from PhotoCraft (scripts/photocraft-commands.ts).
 *
 * Parameters left undefined are dropped: PhotoCraft's own default applies.
 */

export interface Step {
  id: string;
  params: Record<string, unknown>;
}

export function step(id: string, params: Record<string, unknown> = {}): Step {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined) clean[k] = v;
  return { id, params: clean };
}

/** How a new selection combines with the current one (PhotoCraft's two spellings). */
export type Combine = 'replace' | 'add' | 'subtract' | 'intersect';

/** `operation` spelling (select.loadSelection): replace is `new`. */
export function operationOf(combine: Combine | undefined): string | undefined {
  return combine === undefined ? undefined : combine === 'replace' ? 'new' : combine;
}

export const select = {
  all: () => step('select.all'),
  deselect: () => step('select.deselect'),
  inverse: () => step('select.inverse'),
  feather: (radius: number) => step('select.modify.feather', { radius }),
  /** What is selected in document `index`, which has this one's size. */
  sameAs: (index: number) =>
    step('select.loadSelection', { document: index, channel: 'selection' }),
  /** PhotoCraft's own (classical) subject or sky. */
  classical: (which: 'subject' | 'sky', mode?: Combine) => step(`select.${which}`, { mode }),
  /** A rectangle or ellipse, in document pixels. */
  rect: (
    r: { x: number; y: number; width: number; height: number },
    o: { mode?: Combine; ellipse?: boolean; antiAlias?: boolean } = {}
  ) =>
    step('select.rect', {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
      mode: o.mode,
      ellipse: o.ellipse,
      antiAlias: o.antiAlias,
    }),
  polygon: (points: number[][], o: { mode?: Combine; antiAlias?: boolean } = {}) =>
    step('select.lasso', { points, polygonal: true, mode: o.mode, antiAlias: o.antiAlias }),
  magicWand: (
    x: number,
    y: number,
    o: {
      tolerance?: number;
      contiguous?: boolean;
      antiAlias?: boolean;
      sampleAllLayers?: boolean;
      mode?: Combine;
    } = {}
  ) => step('select.magicWand', { x: Math.round(x), y: Math.round(y), ...o }),
  /** Color Range: sampled colors, a tonal range, skin tones or out-of-gamut colors. */
  colorRange: (o: {
    select: 'sampledColors' | 'shadows' | 'midtones' | 'highlights' | 'skinTones' | 'outOfGamut';
    color?: string;
    fuzziness?: number;
    tonalRange?: number | [number, number];
    mode?: Combine;
  }) => step('select.colorRange', o),
  focusArea: (mode?: Combine) => step('select.focusArea', { mode }),
  /** A layer's own pixels (its transparency) as the selection. */
  layerPixels: (layer: number, combine?: Combine) =>
    step('select.loadSelection', {
      layer,
      channel: 'transparency',
      operation: operationOf(combine),
    }),
  /** Select > Modify: expand, contract, smooth or border, by whole pixels. */
  modify: (kind: 'expand' | 'contract' | 'smooth' | 'border', radius: number, atBounds?: boolean) =>
    step(`select.modify.${kind}`, {
      radius,
      ...(kind !== 'border' && atBounds !== undefined ? { applyAtCanvasBounds: atBounds } : {}),
    }),
  featherAt: (radius: number, atBounds?: boolean) =>
    step('select.modify.feather', { radius, applyAtCanvasBounds: atBounds }),
  grow: (tolerance?: number) => step('select.grow', { tolerance }),
  similar: (tolerance?: number) => step('select.similar', { tolerance }),
  refineEdge: (o: {
    radius?: number;
    smooth?: number;
    feather?: number;
    contrast?: number;
    shiftEdge?: number;
    decontaminate?: boolean;
  }) => step('select.refineEdge', o),
  /** Load a layer's mask as the selection. */
  layerMask: (layer: number) => step('select.loadSelection', { layer, channel: 'mask' }),
  /** Transform the selection outline (not the pixels), about its center. */
  transform: (o: { scaleX?: number; scaleY?: number; rotate?: number; dx?: number; dy?: number }) =>
    step('select.transformSelection', o),
  /** Save the selection as a new alpha channel, or into the channel of that name. */
  save: (name: string, replace: boolean) =>
    step(
      'select.saveSelection',
      replace ? { channel: name, operation: 'replace' } : { name, channel: 'new' }
    ),
  /** Load an alpha channel of this document as the selection. */
  loadChannel: (name: string, combine?: Combine) =>
    step('select.loadSelection', { channel: name, operation: operationOf(combine) }),
  /** Load a channel of another open document (an AI mask) as the selection. */
  loadMask: (maskDocument: number, combine?: Combine) =>
    step('select.loadSelection', {
      document: maskDocument,
      channel: 'composite',
      operation: operationOf(combine),
    }),
};

/** PhotoCraft's adjustment layer kinds (`layer.newAdjustmentLayer.<kind>`). */
export const ADJUSTMENT_KINDS = [
  'brightnessContrast',
  'levels',
  'curves',
  'exposure',
  'vibrance',
  'hueSaturation',
  'colorBalance',
  'blackWhite',
  'photoFilter',
  'channelMixer',
  'gradientMap',
  'selectiveColor',
  'colorLookup',
  'invert',
  'posterize',
  'threshold',
] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

export interface AdjustmentLayerOptions {
  name?: string;
  /** 0..1 */
  opacity?: number;
  /** PhotoCraft's blend mode name. */
  mode?: string;
  clipToPrevious?: boolean;
}

export const layer = {
  /** A new adjustment layer; the current selection becomes its mask (nothing selected: a mask that hides nothing). */
  newAdjustment: (
    kind: AdjustmentKind,
    settings: Record<string, unknown>,
    opts: AdjustmentLayerOptions = {}
  ) => step(`layer.newAdjustmentLayer.${kind}`, { ...settings, ...opts }),
  /** A solid color fill layer above the active one; the selection becomes its mask. */
  newSolidFill: (color: string) => step('layer.newFillLayer.solidColor', { color }),
  /** A gradient fill layer above the active one, by angle; the selection becomes its mask. */
  newGradientFill: (g: GradientFill) => step('layer.newFillLayer.gradient', { ...g }),
  /** A gradient fill layer between two points; the selection becomes its mask. */
  newGradientFillAt: (g: GradientFillAt) => step('gradient.fill.create', { ...g }),
  /** Recolor a solid color fill layer in place. */
  setSolidFill: (layer: number, color: string) =>
    step('layer.fill.solidColor.set', { layer, color }),
  /** Fill a shape layer with a color, in place; its outline stays. */
  setShapeFill: (layer: number, color: string) => step('shape.edit', { layer, fill: color }),
};

export type GradientStyle = 'linear' | 'radial' | 'angle' | 'reflected' | 'diamond';

/** Stops as [location 0..1, color]; transparency as [location 0..1, opacity 0..100]. */
export interface GradientStops {
  stops: Array<[number, string]>;
  transparency?: Array<[number, number]>;
  style?: GradientStyle;
  reverse?: boolean;
  dither?: boolean;
}

export interface GradientFill extends GradientStops {
  angle?: number;
  scale?: number;
  offset?: [number, number];
}

export interface GradientFillAt extends GradientStops {
  from: [number, number];
  to: [number, number];
}

/** PhotoCraft's blend mode names, by the verbs' shared names. */
export const BLEND_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  [
    'normal',
    'dissolve',
    'darken',
    'multiply',
    'color_burn',
    'linear_burn',
    'darker_color',
    'lighten',
    'screen',
    'color_dodge',
    'linear_dodge',
    'lighter_color',
    'overlay',
    'soft_light',
    'hard_light',
    'vivid_light',
    'linear_light',
    'pin_light',
    'hard_mix',
    'difference',
    'exclusion',
    'subtract',
    'divide',
    'hue',
    'saturation',
    'color',
    'luminosity',
    'pass_through',
  ].map((m) => [
    m,
    m
      .split('_')
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' '),
  ])
);

export interface LayerProps {
  name?: string;
  visible?: boolean;
  /** 0..1 */
  opacity?: number;
  /** 0..1 */
  fill?: number;
  blend?: string;
  clipped?: boolean;
  locked?: boolean;
}

/** Layer commands. `layer` is PhotoCraft's layer id. */
export const layers = {
  create: (o: { name?: string; opacity?: number; mode?: string } = {}) =>
    step('layer.new.layer', o),
  target: (layer: number) => step('layer.select', { layer }),
  targetMany: (ids: number[]) => step('layer.select', { layers: ids }),
  duplicate: (layer: number, name?: string) => step('layer.duplicate', { layer, name }),
  remove: (layer: number) => step('layer.delete', { layer }),
  set: (layer: number, p: LayerProps) => step('layer.setProps', { layer, ...p }),
  moveTo: (layer: number, target: number, position: 'above' | 'below' | 'into') =>
    step('layer.moveTo', { layer, target, position }),
  mergeDown: (layer: number) => step('layer.mergeDown', { layer }),
  mergeVisible: () => step('layer.mergeVisible'),
  /** Visible layers merged into the active layer when it is an empty pixel layer. */
  stampVisible: () => step('layer.stampVisible'),
  flatten: () => step('layer.flattenImage'),
  group: (name?: string) => step('layer.groupLayers', { name }),
  ungroup: (layer: number) => step('layer.ungroupLayers', { layer }),
  rasterize: (layer: number) => step('layer.rasterize.layer', { layer }),
  copySelection: () => step('layer.new.layerViaCopy'),
  /** Re-tune an adjustment layer: settings left out keep their values. */
  setAdjustment: (layer: number, settings: Record<string, unknown>) =>
    step('layer.setAdjustment', { ...settings, layer }),
};

/** Edit > Fill on the active layer (inside the selection when there is one). */
export const fill = (contents: 'white' | 'black') => step('edit.fill', { contents });

/** A point and a box's four corners (top-left, top-right, bottom-right, bottom-left), in pixels. */
export type Point = [number, number];
export type Quad = [Point, Point, Point, Point];

/** PhotoCraft's resampling names. */
export type Interpolation = 'nearest' | 'bilinear' | 'bicubic';

/** Layer transforms. */
export const transform = {
  /** Map the box `rect` ([x0, y0, x1, y1]) of `layer` onto `quad`, one Free Transform step. */
  toQuad: (layer: number, rect: number[], quad: Quad, interpolation?: Interpolation) =>
    step('edit.transform', { layer, rect, quad, interpolation }),
  /** Move `layer` by whole pixels. */
  translate: (layer: number, dx: number, dy: number) =>
    step('layer.translate', { layer, dx: Math.round(dx), dy: Math.round(dy) }),
};

/** Guides. */
export const guides = {
  add: (orientation: 'horizontal' | 'vertical', position: number) =>
    step('view.newGuide', { orientation, position }),
  layout: (columns: number, rows: number) => step('view.newGuideLayout', { columns, rows }),
  clear: () => step('view.clearGuides'),
};

/** Bringing another document's layers in. */
export const placing = {
  /** Select every layer of the active document. */
  allLayers: () => step('select.allLayers'),
  /** The selected layers as one smart object. */
  toSmartObject: () => step('layer.smartObjects.convertToSmartObject'),
  /** Copy `source`'s selected layers into `document`, moved by `offset`. */
  copyInto: (document: number, source: number, offset: Point, name?: string) =>
    step('layer.copyToDocument', { document, source, offset, name }),
};

/** Channel commands: storing a selection while a step needs another one, and the edit target. */
export const channels = {
  /** A new alpha channel holding the current selection (it becomes the edit target). */
  storeSelection: (name: string) =>
    step('channel.new', { name, fill: 'selection', indicates: 'selected' }),
  loadSelection: (name: string) => step('select.loadSelection', { channel: name }),
  remove: (name: string) => step('channel.delete', { channel: name }),
  targetComposite: () => step('channel.target.composite'),
  duplicate: (name: string, newName: string) =>
    step('channel.duplicate', { channel: name, name: newName }),
  /** Threshold the targeted channel at 50%: a soft selection stored there becomes hard. */
  threshold: () => step('image.adjustments.threshold', { level: 128 }),
  targetLayerMask: () => step('channel.target.layerMask'),
};

/** Layer mask commands. */
export const masks = {
  create: (layer: number, from: 'revealSelection' | 'revealAll' | 'hideAll') =>
    step(`layer.layerMask.${from}`, { layer }),
  remove: (layer: number) => step('layer.layerMask.delete', { layer }),
  apply: (layer: number) => step('layer.layerMask.apply', { layer }),
  enabled: (layer: number, enabled: boolean) => step('layer.layerMask.enabled', { layer, enabled }),
  linked: (layer: number, linked: boolean) => step('layer.layerMask.linked', { layer, linked }),
  /** Invert the edit target (here: the targeted mask). */
  invertTarget: () => step('image.adjustments.invert'),
  /**
   * A white-to-black gradient on the mask: shown at `from`, hidden at `to`. Linear by default;
   * radial draws from `from` (the center) out to `to` (a point on the radius).
   */
  gradient: (layer: number, from: number[], to: number[], style?: 'radial') =>
    step('paint.gradient', {
      layer,
      target: 'mask',
      from,
      to,
      ...(style ? { style } : {}),
      stops: [
        [0, '#ffffff'],
        [1, '#000000'],
      ],
    }),
};

export const file = {
  close: (document: number) => step('file.close', { document, save: 'discard' }),
  /** A new document; it becomes the active one. */
  create: (o: {
    width: number;
    height: number;
    mode?: ColorMode;
    depth?: number;
    /** white, black, transparent or #rrggbb */
    background?: string;
    /** ppi */
    resolution?: number;
    name?: string;
  }) => step('file.new', o),
};

export type Anchor =
  | 'topLeft'
  | 'top'
  | 'topRight'
  | 'left'
  | 'center'
  | 'right'
  | 'bottomLeft'
  | 'bottom'
  | 'bottomRight';

export type Resample = 'automatic' | 'bicubic' | 'bicubicSharper' | 'bicubicSmoother' | 'nearest';

export type ColorMode = 'rgb' | 'grayscale' | 'cmyk' | 'lab';

/** Whole-document commands (the Image menu). Sizes are in pixels. */
export const image = {
  /** The document as it looks, as a new document of one layer. */
  mergedCopy: (name: string) => step('image.duplicate', { name, mergedOnly: true }),
  crop: (r: { x: number; y: number; width: number; height: number }) => step('image.crop', r),
  /** Crop, keeping the layers' pixels past the frame: shadows and strokes at its edge stay right. */
  frame: (r: { x: number; y: number; width: number; height: number }) =>
    step('image.crop', { ...r, deleteCroppedPixels: false }),
  /** Image Size; one side alone keeps the aspect ratio. */
  size: (o: { width?: number; height?: number; resample?: Resample }) => step('image.imageSize', o),
  /** Fit Image: the largest size inside width by height, keeping the aspect ratio. */
  fit: (width: number, height: number, resample?: Resample) =>
    step('file.automate.fitImage', { width, height, resample }),
  /** Print resolution; the pixels stay as they are. */
  ppi: (resolution: number) => step('image.imageSize', { resolution, resample: 'none' }),
  toSrgb: () => step('edit.convertToProfile', { profile: 'srgb' }),
  /** Canvas Size; the added space takes `extensionColor` on a Background layer only. */
  canvasSize: (width: number, height: number, anchor: Anchor, extensionColor?: string) =>
    step('image.canvasSize', { width, height, anchor, extensionColor }),
  rotate90: (clockwise: boolean) =>
    step(clockwise ? 'image.imageRotation.90cw' : 'image.imageRotation.90ccw'),
  rotate180: () => step('image.imageRotation.180'),
  /** Any angle; the canvas grows to hold the corners. */
  rotate: (degrees: number) =>
    step('image.rotation.arbitrary', {
      angle: Math.abs(degrees),
      direction: degrees >= 0 ? 'cw' : 'ccw',
    }),
  flip: (direction: 'horizontal' | 'vertical') =>
    step(
      direction === 'vertical'
        ? 'image.imageRotation.flipCanvasVertical'
        : 'image.imageRotation.flipCanvasHorizontal'
    ),
  mode: (mode: ColorMode) => step(`image.mode.${mode}`),
  /** One-bit halftone; the document must be grayscale first. Flattens. */
  bitmap: (o: { frequency?: number; angle?: number; shape?: string }) =>
    step('image.mode.bitmap', { method: 'halftone', ...o }),
  depth: (bits: 8 | 16 | 32) => step(`image.mode.bits${bits}`),
};

/** The Background layer made a normal layer, when there is one; the active layer stays active. */
export const unlockBackground = () =>
  step('layer.new.layerFromBackground', { ifPresent: true, select: false });

/** Edit > Fill with a color, on the active layer. */
export const fillColor = (color: string) => step('edit.fill', { contents: 'color', color });

/** Move the targeted layer (the one just made) below layer `target`. */
export const moveTargetedBelow = (target: number) =>
  step('layer.moveTo', { layer: { ordinal: 'Trgt' }, target, position: 'below' });

export const history = {
  newSnapshot: (name: string) => step('history.newSnapshot', { name }),
  selectSnapshot: (snapshot: number) => step('history.selectSnapshot', { snapshot }),
  deleteSnapshot: (snapshot: number) => step('history.deleteSnapshot', { snapshot }),
  /** Go to a History panel row (0 = oldest); the rows after it stay redoable. */
  selectState: (state: number) => step('history.selectState', { state }),
};

/**
 * Commands the raw escape hatch may not run: files, preferences, plug-ins, the app, recorded
 * actions and scripts go through the verbs (or not at all). Checked against the 0.24.6 catalogue:
 * these are the commands that read or write files, install or run code, or change the app.
 */
export const DENIED_RAW = new RegExp(
  '^(' +
    [
      'file\\.',
      'app\\.',
      'prefs\\.',
      'plugin\\.',
      'actions\\.',
      'scripts?\\.',
      'droplet',
      'automate\\.',
      'document\\.recent',
      'edit\\.(preferences|keyboardShortcuts|colorSettings|menus|toolbar|customizeSaveFormats)',
      '[a-z]+\\.presets\\.(import|load|save|export)',
      'layer\\.layerStyle\\.contours\\.(load|save)',
      'layer\\.(exportAs|quickExportAsPng)',
      'measurementLog\\.export',
      'swatches\\.(import|export)',
    ].join('|') +
    ')'
);

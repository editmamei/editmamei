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
  /** PhotoCraft's own (classical) subject or sky. */
  classical: (which: 'subject' | 'sky', mode?: Combine) => step(`select.${which}`, { mode }),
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
  /** A new adjustment layer; the current selection becomes its mask (none: no mask). */
  newAdjustment: (
    kind: AdjustmentKind,
    settings: Record<string, unknown>,
    opts: AdjustmentLayerOptions = {}
  ) => step(`layer.newAdjustmentLayer.${kind}`, { ...settings, ...opts }),
};

export const file = {
  close: (document: number) => step('file.close', { document, save: 'discard' }),
};

export const history = {
  newSnapshot: (name: string) => step('history.newSnapshot', { name }),
  selectSnapshot: (snapshot: number) => step('history.selectSnapshot', { snapshot }),
  deleteSnapshot: (snapshot: number) => step('history.deleteSnapshot', { snapshot }),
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

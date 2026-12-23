/**
 * What the PhotoCraft verb examples need around them: the document they work on, and the calls made
 * first. Shared by the tests that run every example (tests/editors/photocraft-contract.test.ts and
 * photocraft-languages.test.ts).
 */
import type { FakeOptions } from './photocraft-fake.ts';

/** The document the examples work on: the layers they name. */
export const LAYERS: FakeOptions['layers'] = [
  { name: 'Logo' },
  { name: 'Title' },
  { name: 'Badge', hasMask: true },
  { name: 'Dodge', hasMask: true },
  { name: 'Vibrance 1', adjustment: 'vibrance' },
  { name: 'Curves 1', adjustment: 'curves', hasMask: true },
  { name: 'Sky edits', children: [{ name: 'Sky' }] },
  { name: 'Photo' },
  { name: 'Poster' },
  { name: 'Portrait', smart: true },
  { name: 'Summer Sale', kind: 'Type' },
  { name: 'Pasted person' },
];

/** What an example needs beyond that document. */
export const SETUP: Record<string, FakeOptions> = {
  ...Object.fromEntries(
    [
      'feather',
      'expand',
      'contract',
      'border',
      'smooth',
      'harden',
      'grow',
      'similar',
      'refine_edge',
      'transform',
    ].map((op) => [`modify_selection ${op}`, { hasSelection: true }])
  ),
  'saved_selection save': { hasSelection: true },
  // PhotoCraft may read the folders its paths name here, so the mask file itself decides.
  'saved_selection import': { readRoots: ['C:/Masks', 'C:/Photos'] },
  'path from_selection': { hasSelection: true },
  ...Object.fromEntries(
    ['to_selection', 'stroke', 'fill', 'clip', 'delete'].map((op) => [
      `path ${op}`,
      { paths: ['Subject outline', 'Arc'] },
    ])
  ),
  'saved_selection load': { savedSelections: ['Sky'] },
  'saved_selection duplicate': { savedSelections: ['Sky'] },
  'saved_selection delete': { savedSelections: ['Sky'] },
  'select invert': { hasSelection: true },
  'smart_object copy': {
    layers: LAYERS!.map((l) => (l.name === 'Logo' ? { ...l, smart: true } : l)),
  },
  'layer copy_selection': { hasSelection: true },
  'layer_mask create': {
    hasSelection: true,
    layers: LAYERS!.map((l) => (l.name === 'Curves 1' ? { ...l, hasMask: false } : l)),
  },
};

export type Call = [verb: string, op: string, args: Record<string, unknown>];

/** Calls an example needs made first: undo needs an edit to undo, redo an undo. */
const FILTERED: Call[] = [['add_effect', 'gaussian_blur', { type: 'gaussian_blur', radius_px: 2 }]];

export const BEFORE: Record<string, Call[]> = {
  'manage_filters show': FILTERED,
  'manage_filters hide': FILTERED,
  'manage_filters remove': FILTERED,
  'manage_filters set_blend': FILTERED,
  'layer_style set': [['layer_style', 'add', { op: 'add', layer: 'Title', style: 'drop_shadow' }]],
  'layer_style remove': [['layer_style', 'add', { op: 'add', layer: 'Title', style: 'stroke' }]],
  'history undo': [['layer', 'create', { op: 'create', name: 'A' }]],
  'history redo': [
    ['layer', 'create', { op: 'create', name: 'A' }],
    ['history', 'undo', { op: 'undo' }],
  ],
};

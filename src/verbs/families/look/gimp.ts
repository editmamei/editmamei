/**
 * The look family in GIMP. GIMP's bridge reads every visible layer and live filter already; the
 * stats are recomputed here from its 256 counts so they match Photoshop's key for key. Histograms
 * are read at full resolution, as Photoshop's are, not from the 1024-pixel preview render.
 *
 * GIMP's selection preview shows red over what is NOT selected, and its mask white where
 * selected: the opposite of Photoshop's. The binding previews an inverted copy of the selection,
 * so both views read the same in every editor, and deletes the copy afterwards.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { editorLabelFor, sc } from '../../adapters/util.js';
import { freshSelectionChannel, gimpSelection } from '../../adapters/gimp-state.js';
import { gimpPreviewSize } from '../core/gimp.js';
import {
  beforeAfterResult,
  histogramResult,
  nothingSelected,
  regionsResult,
  selectionImages,
} from './results.js';
import { CHANNELS, GIMP_LUMINANCE, binsOf, statsOf } from './stats.js';

type Region = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

/** The current selection's channel, which GIMP's histogram takes as its mask. */
function selectedMask(img: number): string {
  const channel = gimpSelection(String(img));
  if (!channel)
    throw new VerbError('Nothing is selected: selected_only needs a selection.', 'bad_input');
  return channel;
}

const histogram = bind('gimp_get_histogram', async (a, ctx) => {
  const channels = (a.channels as string[] | undefined) ?? [...CHANNELS];
  const r = await ctx.invoke('gimp_get_histogram', {
    image: image(ctx),
    channels,
    exact: true,
    ...(a.region !== undefined ? { region: a.region } : {}),
    ...(a.selected_only === true ? { mask: selectedMask(image(ctx)) } : {}),
  });
  if (r.isError) return r;
  const reply = sc(r).channels;
  return histogramResult(
    statsOf(reply, channels),
    binsOf(reply, channels),
    GIMP_LUMINANCE,
    a.region,
    a.bins ?? 32
  );
});

const regions = bind('gimp_compare', async (a, ctx) => {
  const r = await ctx.invoke('gimp_compare', {
    image: image(ctx),
    mode: 'regions',
    region_a: a.a,
    region_b: a.b,
    ...(a.channels !== undefined ? { channels: a.channels } : {}),
  });
  if (r.isError) return r;
  const s = sc(r);
  const channels = (a.channels as string[] | undefined) ?? [...CHANNELS];
  return regionsResult(
    statsOf(s.region_a, channels),
    statsOf(s.region_b, channels),
    GIMP_LUMINANCE,
    a.a as Region,
    a.b as Region
  );
});

const beforeAfter = bind('gimp_compare', async (a, ctx) => {
  const r = await ctx.invoke('gimp_compare', {
    image: image(ctx),
    mode: 'before_after',
    ...(a.region !== undefined ? { region: a.region } : {}),
    ...(a.channels !== undefined ? { channels: a.channels } : {}),
    ...(a.max_px !== undefined ? { max_px: gimpPreviewSize(a.max_px) } : {}),
    ...(a.include_previews === true ? { include_previews: true } : {}),
  });
  if (r.isError) return r;
  const s = sc(r);
  const channels = (a.channels as string[] | undefined) ?? [...CHANNELS];
  const out = beforeAfterResult(
    statsOf(s.before, channels),
    statsOf(s.after, channels),
    GIMP_LUMINANCE,
    a.region
  );
  const images = (r.content ?? []).filter((c) => c.type === 'image');
  // What the pictures do not show: a filter GIMP could not draw, or no pictures because previews are off.
  const notes = [
    ...(typeof s.warning === 'string' ? [s.warning] : []),
    ...(s.previews_withheld === true
      ? ['No pictures: previews to the AI are turned off in the settings.']
      : []),
  ];
  return {
    ...out,
    content: [
      ...images,
      ...(out.content ?? []),
      ...notes.map((text) => ({ type: 'text' as const, text })),
    ],
    structuredContent: {
      ...out.structuredContent,
      ...(typeof s.warning === 'string' ? { warning: s.warning } : {}),
      ...(s.previews_withheld === true ? { previews_withheld: true } : {}),
    },
  };
});

const selectionPreview = bind(
  'gimp_get_selection_preview',
  async (a, ctx) => {
    const img = image(ctx);
    const channel = typeof a.name === 'string' ? a.name : gimpSelection(String(img));
    if (!channel) return nothingSelected();
    const view = String(a.view ?? 'overlay');
    const inverted = freshSelectionChannel();
    const made = await ctx.invoke('gimp_modify_selection', {
      image: img,
      channel,
      op: 'invert',
      output: inverted,
    });
    if (made.isError) return made;
    const { fraction } = sc(made);
    try {
      const r = await ctx.invoke('gimp_get_selection_preview', {
        image: img,
        channel: inverted,
        style: view,
        max_px: gimpPreviewSize(a.max_px),
      });
      return r.isError
        ? r
        : selectionImages(r, view, typeof fraction === 'number' ? 1 - fraction : undefined);
    } finally {
      await ctx.invoke('gimp_modify_selection', { image: img, channel: inverted, op: 'delete' });
    }
  },
  { needs: ['gimp_modify_selection'] }
);

export const gimpLook: AdapterBindings = {
  get_histogram: { default: histogram },
  compare: { before_after: beforeAfter, regions },
  selection_preview: { default: selectionPreview },
};

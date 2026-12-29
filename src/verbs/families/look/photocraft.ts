/**
 * The look family in PhotoCraft. PhotoCraft has no histogram read of its own, so the counts come
 * from its exact composite (a lossless export) and the stats from the same arithmetic as every
 * editor. Live filters, for before_after, are its visible adjustment layers and enabled Smart
 * Filters. Each read leaves the document, its selection and its history as they were.
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { exactComposite, jpegBase64 } from '../../../editors/photocraft/image.js';
import { findLayer } from '../../../editors/photocraft/layers.js';
import {
  beforeAndAfter,
  histogramBins,
  selectionMask,
  selectionView,
  type Bins,
  type Rect,
  resizeMask,
} from '../../../editors/photocraft/look.js';
import { renderPicture } from '../../../editors/photocraft/render.js';
import { direct, docIndex, result, str, type Args } from '../../adapters/photocraft-lib.js';
import { ok } from '../../adapters/util.js';
import { VerbError, type AdapterBindings } from '../../types.js';
import { boundsDiff, boundsText } from './bounds.js';
import {
  beforeAfterResult,
  histogramResult,
  nothingSelected,
  regionsResult,
  selectionImages,
} from './results.js';
import { CHANNELS, PHOTOCRAFT_LUMINANCE, binsOf, statsOf } from './stats.js';

const channelsOf = (a: Args) => (a.channels as string[] | undefined) ?? [...CHANNELS];

/** Only the channels asked for, as `{channel: bins}`. */
const only = (bins: Bins, channels: string[]) =>
  Object.fromEntries(channels.map((c) => [c, bins[c as keyof Bins]]));

/** A region in document pixels, on a render `scale` times the document's size. */
const scaled = (r: Rect, scale: number): Rect => ({
  x: r.x * scale,
  y: r.y * scale,
  width: r.width * scale,
  height: r.height * scale,
});

const histogram = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const channels = channelsOf(a);
  const pc = photoCraft();
  let mask: Uint8Array | undefined;
  if (a.selected_only === true) {
    const sel = await selectionMask(pc, index);
    if (!sel) {
      throw new VerbError('Nothing is selected: selected_only needs a selection.', 'bad_input');
    }
    mask = sel.mask;
  }
  await pc.editing(index);
  const bins = only(
    histogramBins(await exactComposite(pc), { region: a.region as Rect | undefined, mask }),
    channels
  );
  return histogramResult(
    statsOf(bins, channels),
    binsOf(bins, channels),
    PHOTOCRAFT_LUMINANCE,
    a.region,
    a.bins ?? 32
  );
});

const regions = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const channels = channelsOf(a);
  const pc = photoCraft();
  await pc.editing(index);
  const img = await exactComposite(pc);
  const [ra, rb] = [a.a as Rect, a.b as Rect];
  return regionsResult(
    statsOf(only(histogramBins(img, { region: ra }), channels), channels),
    statsOf(only(histogramBins(img, { region: rb }), channels), channels),
    PHOTOCRAFT_LUMINANCE,
    ra,
    rb
  );
});

const layerToRegion = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const region = a.region as Rect;
  const layer = await findLayer(photoCraft(), index, str(a.layer));
  const b = layer.bounds;
  if (!b || b[2] <= 0 || b[3] <= 0) {
    throw new VerbError(`"${layer.name}" has no pixels to measure.`, 'bad_input');
  }
  const d = boundsDiff(
    { left: b[0], top: b[1], right: b[0] + b[2], bottom: b[1] + b[3] },
    {
      left: region.x,
      top: region.y,
      right: region.x + region.width,
      bottom: region.y + region.height,
    },
    a.tolerance_px === undefined ? 10 : Number(a.tolerance_px)
  );
  return ok(boundsText(d), {
    layer: layer.name,
    region,
    verdict: d.verdict,
    aligned: d.aligned,
    layer_bounds: { x: b[0], y: b[1], width: b[2], height: b[3] },
    edge_offsets_px: d.deltas,
    scale: d.scale,
    center_offset_px: d.center_offset_px,
  });
});

const beforeAfter = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const channels = channelsOf(a);
  const maxSide = Math.min(2048, Math.max(256, Number(a.max_px ?? 1024)));
  const { before, after, scale, live } = await beforeAndAfter(photoCraft(), index, maxSide);
  const region = a.region === undefined ? undefined : scaled(a.region as Rect, scale);
  const out = beforeAfterResult(
    statsOf(only(histogramBins(before, { region }), channels), channels),
    statsOf(only(histogramBins(after, { region }), channels), channels),
    PHOTOCRAFT_LUMINANCE,
    a.region
  );
  const none = !live.adjustment_layers.length && !live.smart_filters.length;
  const text = out.content?.find((c) => c.type === 'text');
  const lead = none
    ? 'No visible adjustment layer or enabled Smart Filter: before and after are the same image.\n'
    : '';
  return {
    content: [
      ...(a.include_previews === true
        ? [
            { type: 'image' as const, data: jpegBase64(before, 85), mimeType: 'image/jpeg' },
            { type: 'image' as const, data: jpegBase64(after, 85), mimeType: 'image/jpeg' },
          ]
        : []),
      { type: 'text' as const, text: lead + (text && 'text' in text ? String(text.text) : '') },
    ],
    structuredContent: { ...out.structuredContent, live_filters: live },
  };
});

const selectionPreview = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const view = (str(a.view) ?? 'overlay') as 'overlay' | 'mask';
  const maxSide = Number(a.max_px ?? 1024);
  const pc = photoCraft();
  const sel = await selectionMask(pc, index, str(a.name));
  if (!sel) return nothingSelected();
  let shown;
  if (view === 'overlay') {
    const { image: img } = await renderPicture(pc, index, { maxSide });
    const { width, height } = img;
    const mask = resizeMask(sel, width, height);
    shown = selectionView(img, { mask, width, height }, view, maxSide);
  } else shown = selectionView(undefined, sel, view, maxSide);
  let sum = 0;
  for (const v of sel.mask) sum += v;
  return selectionImages(result('', {}, shown), view, sum / (sel.mask.length * 255));
});

export const photocraftLook: AdapterBindings = {
  get_histogram: { default: histogram },
  compare: { regions, layer_to_region: layerToRegion, before_after: beforeAfter },
  selection_preview: { default: selectionPreview },
};

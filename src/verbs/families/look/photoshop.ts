/**
 * The look family in Photoshop. Histograms and region stats are read from a merged copy of the
 * document, converted to RGB, so they count every visible layer, and the document itself is never
 * touched: its selection, active layer and history stay as they were. Photoshop's own histogram
 * of a document reads only the active layer, and ps_compare_regions replaced the selection.
 */
import { readFile } from 'node:fs/promises';
import { TempDir } from '../../../utils/temp.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { HAS_SELECTION, script } from '../../adapters/photoshop-lib.js';
import { must, ok, sc } from '../../adapters/util.js';
import { decodeJpeg } from '../../reference/image.js';
import { ltrb } from '../core/photoshop.js';
import { runAside } from '../core/ps-history.js';
import { beforeAfter } from './ps-before-after.js';
import { histogramResult, nothingSelected, regionsResult, selectionImages } from './results.js';
import { CHANNELS, PHOTOSHOP_LUMINANCE, binsOf, statsOf } from './stats.js';

type Region = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

/**
 * The body that takes the temp selection channel `ch` out of `src` again: the history steps back to
 * `hs`, so nothing is left to undo. Photoshop set to keep very few history states has dropped `hs`
 * by then, and the channel is removed by hand.
 */
const TAKE_CHANNEL_OUT = `app.activeDocument=src;try{src.activeHistoryState=hs;}catch(e){if(ch)ch.remove();src.activeChannels=src.componentChannels;}`;

/**
 * The 256 counts of luminance, red, green and blue for each region (or the whole image, for
 * null), read from a merged RGB copy that is closed before the script returns. With selectedOnly
 * the copy keeps the document's selection and a region narrows it.
 */
export function measureScript(regions: (Region | undefined)[], selectedOnly = false): string {
  const list = JSON.stringify(regions.map((r) => r ?? null));
  return `var src=app.activeDocument;var W=src.width.as('px'),H=src.height.as('px');
var R=${list};
for(var i=0;i<R.length;i++){var r=R[i];if(r&&(r.x<0||r.y<0||r.x+r.width>W||r.y+r.height>H))throw new Error('Each region must lie inside the image, which is '+W+' x '+H+' px.');}
function a(h){var o=[];for(var k=0;k<h.length;k++)o.push(h[k]);return o;}
var SEL=${selectedOnly};
var keep=false,ch=null,hs=src.activeHistoryState;
function undoKeep(){if(!keep)return;keep=false;${TAKE_CHANNEL_OUT}}
if(SEL&&!${HAS_SELECTION})throw new Error('Nothing is selected: selected_only needs a selection.');
var dup=null;var out=[];
try{
if(SEL){keep=true;ch=src.channels.add();ch.name='editmamei-measure-sel';src.selection.store(ch);}
dup=src.duplicate('editmamei-measure',true);
// Stepping the source's history back to before the temp channel removes it and restores the
// selection exactly; the source must be frontmost for that.
undoKeep();
app.activeDocument=dup;
var sel=SEL?dup.channels.getByName('editmamei-measure-sel'):null;
if(dup.mode!=DocumentMode.RGB)dup.changeMode(ChangeMode.RGB);
var cc=dup.componentChannels;
for(var j=0;j<R.length;j++){var q=R[j];
if(SEL){dup.selection.load(sel);}
if(q)dup.selection.select([[q.x,q.y],[q.x+q.width,q.y],[q.x+q.width,q.y+q.height],[q.x,q.y+q.height]],SEL?SelectionType.INTERSECT:SelectionType.REPLACE,0,false);else if(!SEL)dup.selection.deselect();
dup.activeChannels=cc;
out.push({luminance:a(dup.histogram),red:a(cc[0].histogram),green:a(cc[1].histogram),blue:a(cc[2].histogram)});}
}finally{try{if(dup)dup.close(SaveOptions.DONOTSAVECHANGES);}finally{try{undoKeep();}finally{app.activeDocument=src;}}}
return {width:W,height:H,reads:out};`;
}

async function measure(
  ctx: Parameters<Binding['run']>[1],
  regions: (Region | undefined)[],
  selectedOnly = false
): Promise<unknown[]> {
  const body = measureScript(regions, selectedOnly);
  // Only a read of the selection borrows history states.
  const r = (await (selectedOnly ? runAside(ctx, body) : script(ctx, body))) as
    { reads?: unknown[] } | undefined;
  const reads = r?.reads;
  if (!Array.isArray(reads) || reads.length !== regions.length) {
    throw new VerbError('Photoshop returned no histogram.', 'edit_failed');
  }
  return reads;
}

const histogram = bind('ps_get_histogram', async (a, ctx) => {
  const channels = (a.channels as string[] | undefined) ?? [...CHANNELS];
  const [reply] = await measure(ctx, [a.region as Region | undefined], a.selected_only === true);
  return histogramResult(
    statsOf(reply, channels),
    binsOf(reply, channels),
    PHOTOSHOP_LUMINANCE,
    a.region,
    a.bins ?? 32
  );
});

const regions = bind('ps_compare_regions', async (a, ctx) => {
  const [ra, rb] = [a.a as Region, a.b as Region];
  const [x, y] = await measure(ctx, [ra, rb]);
  const channels = (a.channels as string[] | undefined) ?? [...CHANNELS];
  return regionsResult(statsOf(x, channels), statsOf(y, channels), PHOTOSHOP_LUMINANCE, ra, rb);
});

type Bounds = { left: number; top: number; right: number; bottom: number };

const layerToRegion = bind('ps_get_layer_bounds_diff', async (a, ctx) => {
  const region = a.region as Region;
  const t = ltrb(region);
  const r = await ctx.invoke('ps_get_layer_bounds_diff', {
    layer: a.layer,
    target_left: t.left,
    target_top: t.top,
    target_right: t.right,
    target_bottom: t.bottom,
    ...(a.tolerance_px !== undefined ? { tolerance_px: a.tolerance_px } : {}),
  });
  if (r.isError) return r;
  const s = sc(r) as {
    verdict?: string;
    within_tolerance?: boolean;
    actual_bounds?: Bounds;
    deltas?: Bounds;
    scale_ratio_x?: number;
    scale_ratio_y?: number;
    centroid_offset_x?: number;
    centroid_offset_y?: number;
  };
  const b = s.actual_bounds;
  const text = r.content?.find((c) => c.type === 'text');
  return ok(text && 'text' in text ? String(text.text) : `Verdict: ${s.verdict ?? '?'}.`, {
    layer: a.layer,
    region,
    verdict: s.verdict,
    aligned: s.within_tolerance,
    ...(b
      ? { layer_bounds: { x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top } }
      : {}),
    ...(s.deltas ? { edge_offsets_px: s.deltas } : {}),
    scale: { x: s.scale_ratio_x, y: s.scale_ratio_y },
    center_offset_px: [s.centroid_offset_x, s.centroid_offset_y],
  });
});

const KEEP = 'editmamei-preview-keep';

/** Store the live selection in a channel, so a saved one can stand in while it is previewed. */
const SET_LIVE_ASIDE = `var d=app.activeDocument;var kept=false;
if(${HAS_SELECTION}){try{var ch=d.channels.add();ch.name='${KEEP}';d.selection.store(ch);kept=true;}catch(e){}}
d.activeChannels=d.componentChannels;return {kept:kept};`;

/** Put the live selection back, or clear the selection when there was none. */
const putLiveBack = (kept: boolean) =>
  `var d=app.activeDocument;${
    kept
      ? `var ch=d.channels.getByName('${KEEP}');d.selection.load(ch);ch.remove();`
      : 'd.selection.deselect();'
  }d.activeChannels=d.componentChannels;return {restored:true};`;

/**
 * The live selection drawn twice in a small merged copy: `overlay` red over the photo, `mask`
 * black on white. The copy gets the selection as a channel, as a merged copy keeps none; stepping
 * the photo's history back takes the channel out again, so the drawing adds nothing to undo.
 * A general Photoshop error names the step it came from; `session-log.ts` reads the step. What
 * could not be cleaned up is named too: it is still there.
 */
export function seeScript(overlay: string, mask: string, maxPx: number): string {
  const save = (path: string) => `dup.saveAs(new File(${JSON.stringify(path)}),jpg,true);`;
  return `if(!${HAS_SELECTION})return {rendered:false};
var src=app.activeDocument,hs=src.activeHistoryState,dup=null,ch=null,kept=false,step='store',failed=null,stays=[];
var kind='mode '+String(src.mode).replace('DocumentMode.','')+', depth '+String(src.bitsPerChannel).replace('BitsPerChannelType.','');
function back(){if(!kept)return;kept=false;try{${TAKE_CHANNEL_OUT}}catch(e){if(ch)stays.push('the saved selection "editmamei-see" is still in the photo');throw e;}}
function rgb(r,g,b){var k=new SolidColor();k.rgb.red=r;k.rgb.green=g;k.rgb.blue=b;return k;}
var jpg=new JPEGSaveOptions();jpg.quality=7;jpg.embedColorProfile=false;
try{
kept=true;ch=src.channels.add();ch.name='editmamei-see';src.selection.store(ch);
step='copy';dup=src.duplicate('editmamei-see',true);step='restore';back();app.activeDocument=dup;step='resize';
if(dup.bitsPerChannel!=BitsPerChannelType.EIGHT)dup.bitsPerChannel=BitsPerChannelType.EIGHT;
if(dup.mode!=DocumentMode.RGB)dup.changeMode(ChangeMode.RGB);
var W=dup.width.as('px'),H=dup.height.as('px'),k=${maxPx}/Math.max(W,H);
if(k<1)dup.resizeImage(UnitValue(Math.max(1,Math.round(W*k)),'px'),UnitValue(Math.max(1,Math.round(H*k)),'px'),null,ResampleMethod.BICUBIC);
step='draw';dup.activeChannels=dup.componentChannels;
var sel=dup.channels.getByName('editmamei-see');
dup.artLayers.add();dup.selection.load(sel);dup.selection.fill(rgb(255,0,0),ColorBlendMode.NORMAL,50,false);
dup.selection.deselect();step='save';${save(overlay)}
step='draw';dup.selection.selectAll();dup.selection.fill(rgb(255,255,255));
dup.selection.load(sel);dup.selection.fill(rgb(0,0,0));
dup.selection.deselect();step='save';${save(mask)}
}catch(e){failed=e;}
function saying(more){var e=new Error(String(failed.message)+more);try{e.number=failed.number;e.line=failed.line;}catch(x){}failed=e;}
if(failed&&(failed.number===8800||failed.number===-25920||failed.number===-25923||/general photoshop error/i.test(String(failed.message))))saying(' (selection preview step: '+step+'; '+kind+')');
if(dup)try{dup.close(SaveOptions.DONOTSAVECHANGES);}catch(e){failed=failed||e;stays.push('the copy "editmamei-see" is still open in Photoshop');}
try{back();}catch(e){failed=failed||e;}
app.activeDocument=src;
if(failed){if(stays.length)saying(' Not cleaned up: '+stays.join(', and ')+'.');throw failed;}
return {rendered:true};`;
}

async function previewCurrent(a: Record<string, unknown>, ctx: Parameters<Binding['run']>[1]) {
  const view = String(a.view ?? 'overlay');
  const dir = await TempDir.createForPhotoshop('editmamei-see-');
  try {
    const at = { overlay: dir.path('overlay.jpg'), mask: dir.path('mask.jpg') };
    const r = (await runAside(ctx, seeScript(at.overlay, at.mask, Number(a.max_px ?? 1024)))) as
      { rendered?: boolean } | undefined;
    if (r?.rendered !== true) return nothingSelected();
    const [overlay, mask] = await Promise.all([readFile(at.overlay), readFile(at.mask)]);
    const data = (view === 'mask' ? mask : overlay).toString('base64');
    return selectionImages(
      { content: [{ type: 'image', data, mimeType: 'image/jpeg' }] },
      view,
      darkShare(mask)
    );
  } finally {
    await dir.cleanup();
  }
}

/** How dark a picture is, 0 to 1: of a mask drawn black where selected, the share selected. */
function darkShare(jpeg: Buffer): number {
  const { width, height, data } = decodeJpeg(jpeg);
  let light = 0;
  for (let i = 0; i < data.length; i += 4) light += data[i]!;
  return 1 - light / (width * height * 255);
}

const selectionPreview = bind(
  'ps_get_selection_preview',
  async (a, ctx) => {
    if (a.name === undefined) return previewCurrent(a, ctx);
    // A saved selection is previewed by loading it, then the live selection comes back.
    const kept = ((await script(ctx, SET_LIVE_ASIDE)) as { kept?: boolean } | undefined)?.kept;
    try {
      await must(ctx, 'ps_selection_channel', { op: 'load', channel_name: a.name });
      return await previewCurrent(a, ctx);
    } finally {
      await script(ctx, putLiveBack(kept === true));
    }
  },
  { needs: ['ps_selection_channel'] }
);

export const photoshopLook: AdapterBindings = {
  get_histogram: { default: histogram },
  compare: { before_after: beforeAfter, regions, layer_to_region: layerToRegion },
  selection_preview: { default: selectionPreview },
};

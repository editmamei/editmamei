/**
 * compare op=before_after in Photoshop: the photo as it is, and without its live edits (visible
 * adjustment layers and Smart Filters that are on). Both are measured on copies that are closed
 * again, so the photo keeps its selection, its active layer and its history.
 */
import { readFile } from 'node:fs/promises';
import { BEFORE_AFTER_TIMEOUT_MS } from '../../../utils/operation-timeouts.js';
import { TempDir } from '../../../utils/temp.js';
import { AM, script } from '../../adapters/photoshop-lib.js';
import { VerbError, type Binding } from '../../types.js';
import { beforeAfterResult, withLiveEdits, type LiveEdits } from './results.js';
import { CHANNELS, PHOTOSHOP_LUMINANCE, statsOf } from './stats.js';

type Region = { x: number; y: number; width: number; height: number };

/**
 * `before` is null when nothing is live: both sides are then the same picture. `left_open` names
 * the copies that did not close. With `save`, each picture is written there as a JPEG.
 *
 * A filter is hidden by its index on the selected layer (see fragments_smartobject.go), and read
 * again after: Photoshop can report nothing and leave it on, and the before would then be wrong.
 */
export function beforeAfterScript(
  region: Region | undefined,
  maxPx: number,
  save?: { before: string; after: string }
): string {
  return `${AM}
var src=app.activeDocument,W=src.width.as('px'),H=src.height.as('px'),R=${JSON.stringify(region ?? null)};
if(R&&(R.x<0||R.y<0||R.x+R.width>W||R.y+R.height>H))throw new Error('The region must lie inside the image, which is '+W+' x '+H+' px.');
var open=[],left=[],out=null,failed=null;
function layerRef(id){var r=new ActionReference();r.putIdentifier(c('Lyr '),id);return r;}
function isAdjustment(l){try{return executeActionGet(layerRef(l.id)).getInteger(t('layerKind'))===2;}catch(e){return false;}}
function filtersOn(l){var on=[],q=executeActionGet(layerRef(l.id));
if(!q.hasKey(t('smartObject')))return on;var so=q.getObjectValue(t('smartObject'));
if(!so.hasKey(t('filterFX')))return on;var fx=so.getList(t('filterFX'));
for(var i=0;i<fx.count;i++){var e=fx.getObjectValue(i);if(!e.hasKey(t('enabled'))||e.getBoolean(t('enabled')))on.push(i+1);}
return on;}
function live(set,found){for(var i=0;i<set.layers.length;i++){var l=set.layers[i];if(!l.visible)continue;
if(l.typename==='LayerSet')live(l,found);else if(isAdjustment(l))found.adjustments.push(l);else if(filtersOn(l).length)found.filtered.push(l);}
return found;}
function liveIn(doc){return live(doc,{adjustments:[],filtered:[]});}
function names(ls){var o=[];for(var i=0;i<ls.length;i++)o.push(ls[i].name);return o;}
function copyOf(doc,name,merged){app.activeDocument=doc;var d=doc.duplicate(name,merged);open.push({doc:d,name:name});app.activeDocument=d;return d;}
function closeLast(){var o=open.pop();try{o.doc.close(SaveOptions.DONOTSAVECHANGES);}catch(e){left.push(o.name);}}
function switchOff(doc){var f=liveIn(doc),i;
for(i=0;i<f.adjustments.length;i++){f.adjustments[i].visible=false;if(f.adjustments[i].visible)throw new Error('Photoshop did not hide the adjustment layer "'+f.adjustments[i].name+'" in the copy.');}
for(i=0;i<f.filtered.length;i++){var l=f.filtered[i],on=filtersOn(l);
var s=new ActionDescriptor();s.putReference(c('null'),layerRef(l.id));s.putBoolean(c('MkVs'),false);executeAction(c('slct'),s,DialogModes.NO);
for(var j=0;j<on.length;j++){var r=new ActionReference();r.putIndex(t('filterFX'),on[j]);r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));
var h=new ActionDescriptor();h.putReference(c('null'),r);executeAction(c('Hd  '),h,DialogModes.NO);}
if(filtersOn(l).length)throw new Error('Photoshop did not turn off the Smart Filters of "'+l.name+'" in the copy.');}}
function counts(h){var o=[];for(var i=0;i<h.length;i++)o.push(h[i]);return o;}
function measured(d,path){
if(d.bitsPerChannel!=BitsPerChannelType.EIGHT)d.bitsPerChannel=BitsPerChannelType.EIGHT;
if(d.mode!=DocumentMode.RGB)d.changeMode(ChangeMode.RGB);
var k=${maxPx}/Math.max(W,H);
if(k<1)d.resizeImage(UnitValue(Math.max(1,Math.round(W*k)),'px'),UnitValue(Math.max(1,Math.round(H*k)),'px'),null,ResampleMethod.BICUBIC);else k=1;
var w=d.width.as('px'),h=d.height.as('px'),cc=d.componentChannels;
if(R){var x=Math.min(w-1,Math.round(R.x*k)),y=Math.min(h-1,Math.round(R.y*k));
var x2=Math.min(w,Math.max(x+1,Math.round((R.x+R.width)*k))),y2=Math.min(h,Math.max(y+1,Math.round((R.y+R.height)*k)));
d.selection.select([[x,y],[x2,y],[x2,y2],[x,y2]],SelectionType.REPLACE,0,false);}else d.selection.deselect();
d.activeChannels=cc;
var read={luminance:counts(d.histogram),red:counts(cc[0].histogram),green:counts(cc[1].histogram),blue:counts(cc[2].histogram)};
if(path){d.selection.deselect();var jpg=new JPEGSaveOptions();jpg.quality=10;jpg.embedColorProfile=false;d.saveAs(new File(path),jpg,true);}
return read;}
try{
var f=liveIn(src);
out={adjustment_layers:names(f.adjustments),smart_filters:names(f.filtered),before:null};
out.after=measured(copyOf(src,'editmamei-after',true),${JSON.stringify(save?.after ?? null)});closeLast();
if(f.adjustments.length||f.filtered.length){
var whole=copyOf(src,'editmamei-layers',false);switchOff(whole);
out.before=measured(copyOf(whole,'editmamei-before',true),${JSON.stringify(save?.before ?? null)});}
}catch(e){failed=e;}
while(open.length)closeLast();
app.activeDocument=src;
if(failed){if(left.length)failed=new Error(String(failed.message||failed)+' A copy made for the comparison is still open in Photoshop: '+left.join(', ')+'.');throw failed;}
out.left_open=left;return out;`;
}

const named = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export const beforeAfter: Binding = {
  async run(a, ctx) {
    const channels = (a.channels as string[] | undefined) ?? [...CHANNELS];
    const maxPx = Math.min(2048, Math.max(256, Number(a.max_px ?? 1024)));
    const dir =
      a.include_previews === true
        ? await TempDir.createForPhotoshop('editmamei-compare-')
        : undefined;
    try {
      const at = dir && { before: dir.path('before.jpg'), after: dir.path('after.jpg') };
      const r = (await script(
        ctx,
        beforeAfterScript(a.region as Region | undefined, maxPx, at),
        BEFORE_AFTER_TIMEOUT_MS
      )) as Record<string, unknown> | undefined;
      if (!r?.after) throw new VerbError('Photoshop returned no histogram.', 'edit_failed');
      const live: LiveEdits = {
        adjustment_layers: named(r.adjustment_layers),
        smart_filters: named(r.smart_filters),
      };
      const pictures = at
        ? await Promise.all(
            [r.before ? at.before : at.after, at.after].map(async (path) =>
              (await readFile(path)).toString('base64')
            )
          )
        : [];
      const left = named(r.left_open);
      return withLiveEdits(
        beforeAfterResult(
          statsOf(r.before ?? r.after, channels),
          statsOf(r.after, channels),
          PHOTOSHOP_LUMINANCE,
          a.region
        ),
        live,
        pictures,
        left.length
          ? `A copy made for the comparison did not close and is still open in Photoshop: ${left.join(', ')}. Close it without saving.`
          : undefined
      );
    } finally {
      await dir?.cleanup();
    }
  },
};

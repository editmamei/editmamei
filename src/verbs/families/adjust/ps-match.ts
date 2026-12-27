/**
 * match_layer in Photoshop: a pasted layer's color and tone pulled toward the pixels around or
 * below it, as one Curves layer clipped to it ("Match (<layer>)"), by the arithmetic in
 * src/editors/match-math.ts. Measured on a throwaway duplicate, shrunk: once with only the layer
 * showing, once with only what is below it.
 */
import { readFile } from 'node:fs/promises';
import {
  computeMatch,
  defaultSurround,
  matchName,
  type Computed,
  type MatchRequest,
} from '../../../editors/match-math.js';
import { TempDir, userOwnedTempRoot } from '../../../utils/temp.js';
import { VerbError, type BindContext, type Binding } from '../../types.js';
import {
  AM,
  curvesLayerScript,
  HAS_SELECTION,
  script,
  showHiddenActiveLayer,
  targetLayer,
  TARGET_PIXELS_BODY,
} from '../../adapters/photoshop-lib.js';
import { decodePng } from '../../reference/image.js';
import { matchRequest, matchResult } from './match.js';

/** The longer side the copies are measured at. */
export const MEASURE_PX = 1600;

const px = (v: string) => `${v}.as('px')`;
const filePath = (p: string) => JSON.stringify(p.replace(/\\/g, '/'));

interface Layer {
  id: number;
  name: string;
  /** Why this layer can't be matched. */
  no?: string;
  /** The box of its own pixels: x, y, width, height. */
  box: [number, number, number, number];
  width: number;
  height: number;
}

/** The selected layer, and why it can't be matched when it can't. */
export const LOOK_AT_LAYER = `${AM}
var d=app.activeDocument,L=d.activeLayer;
var r=new ActionReference();r.putIdentifier(c('Lyr '),L.id);var q=executeActionGet(r);
var no='';
if(d.mode!==DocumentMode.RGB)no='match_layer needs an RGB document: convert_mode mode=rgb first.';
else if(d.bitsPerChannel===BitsPerChannelType.THIRTYTWO)no='match_layer needs an 8- or 16-bit document: convert_mode first.';
else if(${HAS_SELECTION})no='match_layer changes the whole layer and a selection is current: select op=none first.';
else if(L.typename==='LayerSet')no=L.name+' is a group: it has no pixels of its own; match a layer inside it.';
else if(L.isBackgroundLayer)no=L.name+' is the Background: nothing is around or below it to match.';
else if(q.hasKey(t('textKey')))no=L.name+' is a text layer: layer op=rasterize it first.';
else if(q.hasKey(t('adjustment')))no=L.name+' is an adjustment layer: it has no pixels of its own.';
else if(L.grouped)no=L.name+' is clipped to the layer below it, and a match would change both: layer op=set clipped=false first.';
var b=L.boundsNoEffects,x=${px('b[0]')},y=${px('b[1]')};
var o={id:L.id,name:L.name,box:[x,y,${px('b[2]')}-x,${px('b[3]')}-y],width:${px('d.width')},height:${px('d.height')}};
if(!no&&(o.box[2]<=0||o.box[3]<=0))no=L.name+' has no pixels to match.';
if(no)o.no=no;
return o;`;

/**
 * Draw the selected layer alone to `source`, and what shows below it to `below`, as small PNGs that
 * keep their transparency. All in a duplicate, so the photo and its history stay as they are.
 */
export function measureScript(source: string, below: string): string {
  return `var d0=app.activeDocument,path=[],p=d0.activeLayer;
while(p.typename!=='Document'){var up=p.parent;for(var i=0;i<up.layers.length;i++)if(up.layers[i].id===p.id){path.unshift(i);break;}p=up;}
var png=new PNGSaveOptions();png.interlaced=false;
function draw(from,file){
app.activeDocument=from;var f=from.duplicate('Editmamei match flat',true);app.activeDocument=f;
try{if(f.bitsPerChannel!==BitsPerChannelType.EIGHT)f.bitsPerChannel=BitsPerChannelType.EIGHT;
var W=${px('f.width')},H=${px('f.height')},k=${MEASURE_PX}/Math.max(W,H);
if(k<1)f.resizeImage(UnitValue(Math.max(1,Math.round(W*k)),'px'),UnitValue(Math.max(1,Math.round(H*k)),'px'),null,ResampleMethod.BILINEAR);
f.saveAs(new File(file),png,true,Extension.LOWERCASE);
}finally{f.close(SaveOptions.DONOTSAVECHANGES);app.activeDocument=from;}}
var w=d0.duplicate('Editmamei match',false);app.activeDocument=w;
try{
var at=w,under=[];
for(var j=0;j<path.length;j++){var ls=at.layers;
for(var m=0;m<ls.length;m++){if(m===path[j])continue;if(ls[m].visible){if(m>path[j])under.push(ls[m]);ls[m].visible=false;}}
at=ls[path[j]];at.visible=true;}
try{at.allLocked=false;}catch(e){}
at.opacity=100;at.fillOpacity=100;at.blendMode=BlendMode.NORMAL;
draw(w,${filePath(source)});
if(!under.length)return {below:false};
at.visible=false;
for(var n=0;n<under.length;n++)under[n].visible=true;
draw(w,${filePath(below)});
return {below:true};
}finally{w.close(SaveOptions.DONOTSAVECHANGES);app.activeDocument=d0;}`;
}

/**
 * Contract and feather the layer's edge as its mask, the mask it had included. Nothing is selected
 * before it, and nothing after.
 */
const edgeScript = (id: number, contract: number, feather: number) => `
function load(kind){var s=new ActionReference();s.putProperty(c('Chnl'),c('fsel'));
var e=new ActionDescriptor();e.putReference(c('null'),s);e.putReference(c('T   '),chan(kind));executeAction(c('setd'),e,DialogModes.NO);}
function chan(kind){var h=new ActionReference();h.putEnumerated(c('Chnl'),c('Chnl'),c(kind));h.putIdentifier(c('Lyr '),${id});return h;}
try{
var keep=null;
if(masked){load('Msk ');keep=d.channels.add();d.selection.store(keep);d.activeChannels=d.componentChannels;}
load('Trsp');
if(keep){d.selection.load(keep,SelectionType.INTERSECT);keep.remove();d.activeChannels=d.componentChannels;}
${contract > 0 ? `d.selection.contract(UnitValue(${contract},'px'));` : ''}
${feather > 0 ? `d.selection.feather(UnitValue(${feather},'px'));` : ''}
if(!${HAS_SELECTION})throw new Error('Nothing of the layer is left inside its edge: give a smaller edge_contract_px.');
if(masked){var e3=new ActionDescriptor();e3.putReference(c('null'),chan('Msk '));executeAction(c('Dlt '),e3,DialogModes.NO);}
var md=new ActionDescriptor();md.putClass(c('Nw  '),c('Chnl'));var mr=new ActionReference();mr.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));
md.putReference(c('At  '),mr);md.putEnumerated(c('Usng'),c('UsrM'),c('RvlS'));executeAction(c('Mk  '),md,DialogModes.NO);
}catch(e){d.selection.deselect();throw e;}
${TARGET_PIXELS_BODY}`;

/**
 * The clipped Curves layer over the selected layer. The new one is made before the match it replaces
 * goes. `clipped` is read back.
 */
export function applyScript(
  layer: Pick<Layer, 'id' | 'name'>,
  curves: Computed['curves'],
  edge: { contract: number; feather: number }
): string {
  const name = matchName(layer.name);
  const points = Object.entries(curves).map(([channel, pts]) => ({
    channel,
    points: pts as [number, number][],
  }));
  return `${AM}
var d=app.activeDocument,L=d.activeLayer;
if(L.id!==${layer.id})throw new Error('The selected layer changed while it was measured.');
var lr=new ActionReference();lr.putIdentifier(c('Lyr '),L.id);var ld=executeActionGet(lr);
var masked=ld.hasKey(t('hasUserMask'))&&ld.getBoolean(t('hasUserMask'));
var up=L.parent.layers,old=null;
for(var i=0;i<up.length;i++){if(up[i].name!==${JSON.stringify(name)})continue;
var ir=new ActionReference();ir.putIdentifier(c('Lyr '),up[i].id);if(executeActionGet(ir).hasKey(t('adjustment'))){old=up[i];break;}}
${edge.contract > 0 || edge.feather > 0 ? edgeScript(layer.id, edge.contract, edge.feather) : ''}
if(old)d.activeLayer=old;
(function(){${curvesLayerScript(points, name)}})();
var made=d.activeLayer;
if(!made.grouped)made.grouped=true;
var replaced=old!==null;
if(old)old.remove();
d.activeLayer=made;
return {curves:made.name,clipped:made.grouped,replaced:replaced};`;
}

async function measure(ctx: BindContext) {
  const dir = await TempDir.createWithRoot(userOwnedTempRoot(), 'editmamei-match-');
  try {
    const at = { source: dir.path('layer.png'), below: dir.path('below.png') };
    const r = (await script(ctx, measureScript(at.source, at.below))) as { below?: boolean };
    if (r?.below !== true) {
      throw new VerbError(
        'There are no visible layers below this layer to match against.',
        'bad_input'
      );
    }
    const [source, below] = await Promise.all([readFile(at.source), readFile(at.below)]);
    return { source: decodePng(source), below: decodePng(below) };
  } finally {
    await dir.cleanup();
  }
}

export const photoshopMatch: Binding = {
  async run(a, ctx) {
    const r: MatchRequest = matchRequest(a);
    await targetLayer(ctx, a);
    await showHiddenActiveLayer(ctx, a);
    const layer = (await script(ctx, LOOK_AT_LAYER)) as Layer | undefined;
    if (!layer?.box)
      throw new VerbError('Photoshop did not say which layer is selected.', 'edit_failed');
    if (layer.no) throw new VerbError(layer.no, 'bad_input');
    const surround = r.surroundPx ?? defaultSurround(layer.box[2], layer.box[3]);
    const { source, below } = await measure(ctx);
    const scale = source.width / layer.width;
    const m = computeMatch(
      source,
      below,
      r,
      layer.box.map((v) => Math.round(v * scale)),
      Math.max(1, surround * scale),
      scale
    );
    if (m.problem) throw new VerbError(m.problem, 'bad_input');
    const edge = { contract: r.edgeContractPx, feather: r.edgeFeatherPx };
    const done = (await script(ctx, applyScript(layer, m.curves, edge))) as {
      curves: string;
      clipped: boolean;
      replaced: boolean;
    };
    if (!done.clipped) {
      throw new VerbError(
        `Photoshop made the Curves layer "${done.curves}" but did not clip it to "${layer.name}", so it changes everything below: delete it, or clip it with layer op=set clipped=true.`,
        'edit_failed'
      );
    }
    return matchResult(
      {
        layer: layer.name,
        curves: done.curves,
        replaced: done.replaced,
        surroundPx: r.reference === 'surround' ? surround : null,
        measured: m.measured,
        channels: m.channels,
        edge:
          edge.contract > 0 || edge.feather > 0
            ? { contract_px: edge.contract, feather_px: edge.feather }
            : null,
      },
      r.reference
    );
  },
};

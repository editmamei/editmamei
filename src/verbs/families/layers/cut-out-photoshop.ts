/** place_image op=cut_out in Photoshop: the thing comes along as a masked smart object. */
import type { BindContext, DocRef } from '../../types.js';
import { AM, HAS_SELECTION, script, TARGET_PIXELS_BODY } from '../../adapters/photoshop-lib.js';
import type { Box, CutOutKit } from './cut-out.js';

const px = (v: string) => `${v}.as('px')`;

/** Leaves only the part of the selection inside `b`, with the whole of it kept in a channel. */
const within = (b: Box) => {
  const [r, foot] = [b.x + b.width, b.y + b.height];
  return `var ch=d.channels.add();ch.name='editmamei-whole';d.selection.store(ch);d.activeChannels=d.componentChannels;
d.selection.select([[${b.x},${b.y}],[${r},${b.y}],[${r},${foot}],[${b.x},${foot}]],SelectionType.INTERSECT,0,false);`;
};
const WHOLE_AGAIN = `d.selection.load(ch);ch.remove();d.activeChannels=d.componentChannels;`;

/** The document's size and the box around what is selected, or the part of that in `strip`. */
const measureScript = (
  strip?: Box
) => `var d=app.activeDocument;var o={width:${px('d.width')},height:${px('d.height')}};
${strip ? within(strip) : ''}
if(${HAS_SELECTION}){var b=d.selection.bounds;o.box={x:${px('b[0]')},y:${px('b[1]')},width:${px('b[2]')}-${px('b[0]')},height:${px('b[3]')}-${px('b[1]')}};}
${strip ? WHOLE_AGAIN : ''}
return o;`;

/**
 * A merged copy comes with nothing selected. The selection is saved into the copy, as Save Selection
 * does with another document as its destination, so the photo's own channels and history stay as is.
 */
const TAKE_SELECTION = `app.activeDocument=d0;
var q=new ActionDescriptor();var qs=new ActionReference();qs.putProperty(c('Chnl'),c('fsel'));q.putReference(c('null'),qs);
var qd=new ActionReference();qd.putIdentifier(c('Dcmn'),c0.id);q.putReference(c('T   '),qd);
q.putString(c('Nm  '),'editmamei-taken');executeAction(c('Dplc'),q,DialogModes.NO);
app.activeDocument=c0;var ct=c0.channels.getByName('editmamei-taken');c0.selection.load(ct);ct.remove();c0.activeChannels=c0.componentChannels;`;

export const copyScript = (
  selected: boolean
) => `${AM}var d0=app.activeDocument;var c0=d0.duplicate('Editmamei cut-out',true);app.activeDocument=c0;
${selected ? `try{${TAKE_SELECTION}}catch(e){c0.close(SaveOptions.DONOTSAVECHANGES);app.activeDocument=d0;throw e;}` : ''}
return {id:c0.id};`;

const FIND_DOC = `function docOf(id){for(var i=0;i<app.documents.length;i++)if(app.documents[i].id===id)return app.documents[i];throw new Error('Document '+id+' is not open.');}
function groupOf(list,n){for(var i=0;i<list.length;i++){var L=list[i];if(L.typename==='LayerSet'){if(L.name===n)return L;var r=groupOf(L.layers,n);if(r)return r;}}return null;}`;

/**
 * In the temporary document: crop to the part that comes along, make it a smart object, mask it by
 * the selection. Then copy that layer across and fit it, measured without its mask.
 */
export function putScript(from: number, to: number, how: Parameters<CutOutKit['put']>[2]): string {
  const { keep: k, to: b } = how;
  return `${AM}${FIND_DOC}
var from=docOf(${from}),to=docOf(${to});
app.activeDocument=to;var sel=to.activeLayer;
var g=${how.group === undefined ? 'null' : `groupOf(to.layers,${JSON.stringify(how.group)})`};
${how.group === undefined ? '' : `if(!g)throw new Error(${JSON.stringify(`No group named "${how.group}".`)});`}
app.activeDocument=from;
var ch=from.channels.add();ch.name='editmamei-cut';from.selection.store(ch);from.selection.deselect();
from.activeChannels=from.componentChannels;
if(from.layers.length>1)from.mergeVisibleLayers();
from.crop([UnitValue(${k.x},'px'),UnitValue(${k.y},'px'),UnitValue(${k.x + k.width},'px'),UnitValue(${k.y + k.height},'px')]);
if(from.activeLayer.isBackgroundLayer)from.activeLayer.isBackgroundLayer=false;
executeAction(t('newPlacedLayer'),undefined,DialogModes.NO);
from.selection.load(from.channels.getByName('editmamei-cut'));
var md=new ActionDescriptor();md.putClass(c('Nw  '),c('Chnl'));var mr=new ActionReference();mr.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));
md.putReference(c('At  '),mr);md.putEnumerated(c('Usng'),c('UsrM'),c('RvlS'));executeAction(c('Mk  '),md,DialogModes.NO);
from.activeLayer.name=${JSON.stringify(how.name)};
from.activeLayer.duplicate(to,ElementPlacement.PLACEATBEGINNING);
app.activeDocument=to;
var lay=to.layers[0];
function whole(){var r=new ActionReference();r.putProperty(c('Prpr'),t('boundsNoMask'));r.putIdentifier(c('Lyr '),lay.id);
var q=executeActionGet(r).getObjectValue(t('boundsNoMask'));var v=function(s){return q.getUnitDoubleValue(t(s));};
return {x:v('left'),y:v('top'),width:v('right')-v('left'),height:v('bottom')-v('top')};}
try{
to.activeLayer=lay;
if(g)lay.move(g,ElementPlacement.INSIDE);
else if(sel&&sel!==lay&&!sel.isBackgroundLayer)try{lay.move(sel,ElementPlacement.PLACEBEFORE);}catch(e){}
to.activeLayer=lay;
var w=whole();
lay.resize(${b.width}/w.width*100,${b.height}/w.height*100,AnchorPosition.MIDDLECENTER);
w=whole();lay.translate(UnitValue(${b.x}-w.x,'px'),UnitValue(${b.y}-w.y,'px'));
${TARGET_PIXELS_BODY}
return {layer:lay.name,box:whole()};
}catch(e){try{lay.remove();to.activeLayer=sel;}catch(x){}throw e;}`;
}

export const photoshopCutOut: CutOutKit = {
  async copy(ctx, selected) {
    const r = (await script(ctx, copyScript(selected))) as { id: number };
    return { editor: ctx.doc!.editor, id: String(r.id) } satisfies DocRef;
  },
  measure: async (ctx, strip) =>
    (await script(ctx, measureScript(strip))) as Awaited<ReturnType<CutOutKit['measure']>>,
  put: async (ctx, from, how) =>
    (await script(ctx, putScript(Number(from.id), Number(ctx.doc!.id), how))) as { layer: string },
  async close(ctx: BindContext) {
    await script(
      ctx,
      `${FIND_DOC}docOf(${Number(ctx.doc!.id)}).close(SaveOptions.DONOTSAVECHANGES);return {closed:true};`
    );
  },
};

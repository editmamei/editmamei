/**
 * The text and drawing family in Photoshop. Shapes, guides, brush strokes and most path ops run
 * Photoshop's own tools. Text, path create and path stroke run small scripts: text so size and
 * position mean the same as in GIMP (pixels, and the layer's top-left corner), path create because
 * no tool builds a path from points, and path stroke because the tool's stroke ignores brush size
 * and color.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import {
  requireGroup,
  AM,
  script,
  showHiddenActiveLayer,
  targetLayer,
} from '../../adapters/photoshop-lib.js';
import { hexToRgb, must, ok, pick, sc, withFields } from '../../adapters/util.js';
import { PAINT_TOOLS } from './spec.js';
import { findNamedObject } from '../core/named-object.js';
import { namedLayer, onPixels, placeOf, withNote } from '../retouch/photoshop.js';

type Args = Record<string, unknown>;
type Region = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

/** U+2028 and U+2029, which end a line inside an ES3 string. */
const LINE_SEPARATORS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');

/** A value as an ExtendScript literal, with the line separators escaped. */
export function js(value: unknown): string {
  return JSON.stringify(value ?? null).replace(
    LINE_SEPARATORS,
    (ch) => `\\u${ch.charCodeAt(0).toString(16)}`
  );
}

// ── text ────────────────────────────────────────────────────────────────────

const JUSTIFICATION: Record<string, string> = {
  left: 'LEFT',
  center: 'CENTER',
  right: 'RIGHT',
  justify: 'FULLYJUSTIFIED',
};

/**
 * Find an installed font by PostScript name, full name, family and style ("Inter SemiBold"), or
 * family alone (preferring its regular style), ignoring case, spaces and hyphens. On a miss, throw
 * with the family's styles when the request names a family, else the closest families.
 */
export const FONT_LOOKUP = `function findFont(want){
function K(s){return String(s).toLowerCase().replace(/[ _.-]+/g,'');}
var kw=K(want),lw=String(want).toLowerCase(),full=null,fs=null,fam=null,famReg=false,best=null,bestLen=0;
if(kw==='')throw new Error('font is empty: name an installed font. inspect what=fonts lists them.');
for(var i=0;i<app.fonts.length;i++){var f=app.fonts[i],pn=f.postScriptName,kf=K(f.family),fl=String(f.family).toLowerCase();
if(pn===want)return pn;
if(full===null&&(K(f.name)===kw||K(pn)===kw))full=pn;
if(fs===null&&K(f.family+' '+f.style)===kw)fs=pn;
if(kf===kw&&!famReg){if(/^(regular|roman|book|normal)$/i.test(String(f.style))){fam=pn;famReg=true;}else if(fam===null)fam=pn;}
if(fl.length>bestLen&&(lw.indexOf(fl+' ')===0||lw.indexOf(fl+'-')===0)){best=String(f.family);bestLen=fl.length;}}
if(full!==null)return full;if(fs!==null)return fs;if(fam!==null)return fam;
if(best!==null){var st=[],had={};for(var s=0;s<app.fonts.length&&st.length<20;s++){var h=app.fonts[s];if(String(h.family)===best&&!had[h.postScriptName]){had[h.postScriptName]=true;st.push(h.style+' ('+h.postScriptName+')');}}
throw new Error('No style of '+best+' matches "'+want+'". Its styles: '+st.join('; ')+'. Pass the PostScript name in parentheses.');}
var parts=String(want).replace(/([a-z])([A-Z])/g,'$1 $2').split(/[^A-Za-z0-9]+/),words=[];
for(var w=0;w<parts.length;w++)if(parts[w].length>=3)words.push(parts[w].toLowerCase());
var seen={},near=[];
for(var j=0;j<app.fonts.length&&near.length<10&&words.length;j++){var g=app.fonts[j],fm=String(g.family);
if(!seen[fm]&&fm.toLowerCase().indexOf(words[0])>=0){seen[fm]=true;near.push(fm+' ('+g.postScriptName+')');}}
throw new Error('No installed font matches "'+want+'".'+(near.length?' Closest: '+near.join('; ')+'.':'')+' inspect what=fonts with a filter lists them all.');}`;

/** Where on_object puts the text: centered on (cx, cy), `width` pixels wide. */
export interface TextFit {
  cx: number;
  cy: number;
  width: number;
}

/** Photoshop's WarpStyle name for a warp style: arc_lower is ARCLOWER. */
export const warpStyleName = (style: unknown) => String(style).replace(/_/g, '').toUpperCase();

/**
 * Create a text layer, or restyle the active one, with every style field at once. Size is set in
 * points from pixels at the document's ppi (the script runner pins type units to points). The
 * layer's top-left corner is then put at `at` (create), or back where it was (set). With `fit`
 * the text is sized to the fit's width instead, and centered on its point.
 */
export function textScript(a: Args, create: boolean, fit?: TextFit): string {
  const lines: string[] = [];
  const box = a.box as { width: number; height?: number } | undefined;
  if (a.text !== undefined) lines.push(`T.contents=${js(String(a.text).replace(/\r?\n/g, '\r'))};`);
  if (a.font !== undefined) lines.push('T.font=ps;');
  if (a.size_px !== undefined) lines.push('T.size=pt;');
  if (a.color !== undefined) {
    const [r, g, b] = hexToRgb(a.color);
    lines.push(
      `var col=new SolidColor();col.rgb.red=${r};col.rgb.green=${g};col.rgb.blue=${b};T.color=col;`
    );
  }
  if (a.align !== undefined)
    lines.push(`T.justification=Justification.${JUSTIFICATION[String(a.align)]};`);
  // A box makes it paragraph text: its position is the box's top-left corner, and the box keeps
  // the size it is given, so the bounds-based move below is left out.
  if (box) {
    lines.push(
      'T.kind=TextType.PARAGRAPHTEXT;',
      `T.width=new UnitValue(${Number(box.width)},'px');`,
      box.height !== undefined ? `T.height=new UnitValue(${Number(box.height)},'px');` : ''
    );
  }
  const warp = a.warp as { style: string; bend?: number } | undefined;
  const warpLines = warp
    ? `T.warpStyle=WarpStyle.${warpStyleName(warp.style)};${warp.style === 'none' ? '' : `T.warpBend=${Number(warp.bend ?? 30)};`}`
    : '';
  // Warp, measure, size to the width (a warp scales with the type; Photoshop caps type at
  // 1296 pt), then center.
  const fitLines = fit
    ? `${warpLines}
var fb=L.bounds;var fw=fb[2].as('px')-fb[0].as('px');
if(fw>0){var ns=T.size.as('pt')*${fit.width}/fw;T.size=Math.max(1,Math.min(1296,ns));}
var cb=L.bounds;L.translate(${fit.cx}-(cb[0].as('px')+cb[2].as('px'))/2,${fit.cy}-(cb[1].as('px')+cb[3].as('px'))/2);`
    : '';
  const [x, y] = fit ? [fit.cx, fit.cy] : create ? (a.at as number[]) : [0, 0];
  // In the script, `shown` is false for text that doesn't show: it has no place to be moved back to.
  return `${FONT_LOOKUP}
var doc=app.activeDocument;var res=doc.resolution;
var ps=${a.font !== undefined ? `findFont(${js(a.font)})` : 'null'};
var px=${a.size_px !== undefined ? Number(a.size_px) : 'null'};var pt=px===null?null:px*72/res;
if(pt!==null&&pt>1296)throw new Error('size_px '+px+' is more than Photoshop allows here: at most '+Math.floor(1296*res/72)+' px at '+res+' ppi.');
${
  create
    ? `var L=doc.artLayers.add();L.kind=LayerKind.TEXT;var T=L.textItem;var x=${x},y=${y};var shown=true;`
    : `var L=doc.activeLayer;
if(L.typename!=='ArtLayer'||__kindOf(L)!==LayerKind.TEXT)throw new Error('Layer "'+L.name+'" is not a text layer; text set changes text layers only.');
var T=L.textItem;var b0=L.bounds;var x=b0[0].as('px'),y=b0[1].as('px');var shown=b0[2].as('px')>b0[0].as('px');`
}
${lines.join('\n')}
${create ? 'T.position=[x,y];' : ''}
${fit ? `${fitLines}var b=L.bounds;` : `${warpLines}${box ? 'var b=L.bounds;' : "var b=L.bounds;if(shown&&b[2].as('px')>b[0].as('px')){L.translate(x-b[0].as('px'),y-b[1].as('px'));b=L.bounds;}"}`}
var out={layer:L.name,font:T.font,size_px:Math.round(T.size.as('pt')*res/72*100)/100,bounds:{x:b[0].as('px'),y:b[1].as('px'),width:b[2].as('px')-b[0].as('px'),height:b[3].as('px')-b[1].as('px')}};
// Photoshop throws for a justification that was never set: such text is left out of it.
try{var j=String(T.justification).replace('Justification.','');if(j==='LEFT'||j==='CENTER'||j==='RIGHT')out.align=j.toLowerCase();}catch(e){}
if(T.kind==TextType.PARAGRAPHTEXT)out.box={width:Math.round(T.width.as('px')),height:Math.round(T.height.as('px'))};
if(T.kind==TextType.PARAGRAPHTEXT&&out.bounds.width<=0&&T.contents.replace(/\\s/g,'')!=='')out.warning='None of the text shows: its box is too small for letters of this size. Give box a larger height, or a smaller size_px.';
return out;`;
}

/** Photoshop's paragraph text: a box needs both sides, and nothing here fits text to it. */
function checkBox(a: Args, mustHaveHeight: boolean): void {
  const lacking = ['fit', 'min_size_px'].filter((k) => a[k] !== undefined);
  if (lacking.length) {
    throw new VerbError(
      `Fitting text to a box isn’t available through Editmamei yet in Photoshop: leave out ${lacking.join(' and ')}, or use GIMP or PhotoCraft.`,
      'unsupported_field',
      { editor: 'photoshop', fields: lacking }
    );
  }
  const box = a.box as { height?: number } | undefined;
  if (box && box.height === undefined && mustHaveHeight) {
    throw new VerbError(
      'A Photoshop text box needs a height as well as a width: a box with width only isn’t available through Editmamei yet.',
      'unsupported_field',
      { editor: 'photoshop', fields: ['box'] }
    );
  }
}

/** Where on_object puts the text, from the finder. */
async function fitOnObject(a: Args, ctx: BindContext): Promise<{ fit: TextFit; label: string }> {
  const on = a.on_object as { label?: unknown; which?: unknown; width_share?: unknown };
  const o = await findNamedObject(on, ctx, 'on_object.label');
  const [l, t, r, b] = o.chosen.bbox;
  const share = on.width_share === undefined ? 0.9 : Number(on.width_share);
  return {
    fit: {
      cx: Math.round((l + r) / 2),
      cy: Math.round((t + b) / 2),
      width: Math.round((r - l) * share),
    },
    label: o.label,
  };
}

const textOps: Record<string, Binding> = {
  create: bind('ps_text', async (a, ctx) => {
    checkBox(a, true);
    if ((a.at === undefined) === (a.on_object === undefined)) {
      throw new VerbError('text create takes at or on_object: one of them.', 'bad_input');
    }
    if (a.on_object !== undefined && a.box !== undefined) {
      throw new VerbError(
        'on_object sizes the text to the thing: leave out box, or give at instead.',
        'bad_input'
      );
    }
    const on = a.on_object !== undefined ? await fitOnObject(a, ctx) : undefined;
    // On an object the size is measured and scaled, so the starting size only needs to be large.
    const start = on ? { size_px: 200 } : { size_px: 48 };
    const r = (await script(
      ctx,
      textScript({ ...start, color: '#000000', align: on ? 'center' : 'left', ...a }, true, on?.fit)
    )) as Args;
    return ok(
      [
        `Added the text layer "${String(r?.layer ?? '')}"${on ? ` on the ${on.label}` : ''}.`,
        r?.warning,
      ]
        .filter(Boolean)
        .join(' '),
      { ...(r ?? {}), ...(on ? { on_object: on.label } : {}) }
    );
  }),
  set: bind('ps_text', async (a, ctx) => {
    if (
      !['text', 'font', 'size_px', 'color', 'align', 'box', 'warp'].some((k) => a[k] !== undefined)
    ) {
      throw new VerbError(
        'text set needs something to change: text, font, size_px, color, align, box or warp.',
        'bad_input'
      );
    }
    // On a layer that is already paragraph text, a box with a width alone keeps its height.
    checkBox(a, false);
    await targetLayer(ctx, a);
    // The script moves the layer back to where it was, and Photoshop refuses any move of a hidden
    // layer, even by zero, so it fails with the text already changed.
    await showHiddenActiveLayer(ctx, a);
    const r = (await script(ctx, textScript(a, false))) as Args;
    return ok(
      [`Changed the text layer "${String(r?.layer ?? '')}".`, r?.warning].filter(Boolean).join(' '),
      r ?? {}
    );
  }),
};

// ── shape ───────────────────────────────────────────────────────────────────

const rgb = (hex: unknown) => {
  const [r, g, b] = hexToRgb(hex);
  return { r, g, b };
};

/** shape onto ps_shape's own fields. */
export function shapeArgs(a: Args): Args {
  if (a.op === 'line') {
    const [[sx, sy], [ex, ey]] = a.points as number[][];
    return {
      type: 'line',
      start_x: sx,
      start_y: sy,
      end_x: ex,
      end_y: ey,
      weight: Number(a.stroke_px ?? 4),
      fill_color: rgb(a.stroke ?? '#000000'),
    };
  }
  const r = a.region as Region;
  const strokePx = a.stroke_px !== undefined ? Number(a.stroke_px) : a.stroke !== undefined ? 2 : 0;
  return {
    type: a.op,
    left: r.x,
    top: r.y,
    right: r.x + r.width,
    bottom: r.y + r.height,
    fill_color: rgb(a.fill ?? '#000000'),
    ...(strokePx > 0 ? { stroke_width: strokePx, stroke_color: rgb(a.stroke ?? '#000000') } : {}),
    ...(a.op === 'rectangle' && a.corner_radius_px !== undefined
      ? { corner_radius: a.corner_radius_px }
      : {}),
  };
}

const shapeOp = bind(
  'ps_shape',
  async (a, ctx) => {
    if (a.group !== undefined) await requireGroup(ctx, a.group);
    const r = await ctx.invoke('ps_shape', shapeArgs(a));
    if (r.isError) return r;
    const name = sc(r).layer_name;
    if (a.group !== undefined) {
      if (typeof name !== 'string') {
        throw new VerbError("Couldn't read the new shape's name.", 'edit_failed');
      }
      await must(ctx, 'ps_group', { op: 'add_layer', layer_name: name, group_name: a.group });
    }
    return typeof name === 'string' ? withFields(r, { layer: name }) : r;
  },
  { alsoTools: ['ps_group'] }
);

// ── path ────────────────────────────────────────────────────────────────────

type Handle = { in?: number[]; out?: number[] };

/**
 * Each point with its bezier handles, as the brush-stroke tool's anchors take them. handles has
 * one entry per point; an entry needs both in and out, or neither for a sharp corner.
 */
export function anchorsOf(points: number[][], handles: unknown): Args[] {
  const h = (handles ?? []) as Handle[];
  if (handles !== undefined && h.length !== points.length) {
    throw new VerbError(
      `handles needs one entry per point: ${points.length} points, ${h.length} handles. Use {} for a sharp corner.`,
      'bad_input',
      { fields: ['handles'] }
    );
  }
  return points.map(([x, y], i) => {
    const e = h[i] ?? {};
    if ((e.in === undefined) !== (e.out === undefined)) {
      throw new VerbError(
        `handles[${i}] needs both in and out for a curve, or neither for a sharp corner.`,
        'bad_input',
        { fields: ['handles'] }
      );
    }
    return e.in && e.out ? { x, y, in: e.in, out: e.out } : { x, y };
  });
}

/**
 * A new saved path through `points`, joined by straight segments, curved where a point has
 * handles. Photoshop's leftDirection is the handle the curve leaves by, rightDirection the one it
 * arrives by (the reverse of Adobe's documentation), as the brush-stroke tool sets them.
 */
export function pathFromPointsScript(
  name: string,
  points: number[][],
  closed: boolean,
  handles?: unknown
): string {
  const A = anchorsOf(points, handles).map((p) => [
    p.x,
    p.y,
    ...((p.out as number[] | undefined) ?? [p.x, p.y]),
    ...((p.in as number[] | undefined) ?? [p.x, p.y]),
    p.in ? 1 : 0,
  ]);
  // Path coordinates set through the DOM are points (1/72 inch) whatever the ruler units say, so
  // pixels are scaled by 72 / resolution: without it a 300 ppi photo gets every point 4.17x too far.
  return `var doc=app.activeDocument;var nm=${js(name)};
for(var i=0;i<doc.pathItems.length;i++)if(doc.pathItems[i].name===nm)throw new Error('A path named "'+nm+'" exists already. Pick another name, or delete it first.');
var P=${js(A)};var pts=[];var K=72/doc.resolution;
for(var j=0;j<P.length;j++){var p=new PathPointInfo();p.kind=P[j][6]?PointKind.SMOOTHPOINT:PointKind.CORNERPOINT;p.anchor=[P[j][0]*K,P[j][1]*K];p.leftDirection=[P[j][2]*K,P[j][3]*K];p.rightDirection=[P[j][4]*K,P[j][5]*K];pts.push(p);}
var sp=new SubPathInfo();sp.closed=${closed ? 'true' : 'false'};sp.operation=ShapeOperation.SHAPEADD;sp.entireSubPath=pts;
doc.pathItems.add(nm,[sp]);
return {path:nm,points:P.length,closed:${closed ? 'true' : 'false'}};`;
}

/** The path named `name` (or the work path) as `P`, or a clear error. */
function findPath(name: unknown): string {
  return `var doc=app.activeDocument;var nm=${js(typeof name === 'string' ? name : null)};var P=null;
for(var i=0;i<doc.pathItems.length;i++){var it=doc.pathItems[i];if(nm===null?it.kind==PathKind.WORKPATH:it.name===nm){P=it;break;}}
if(P===null)throw new Error(nm===null?'There is no work path. Name a path with path; path op=list lists them.':'No path named "'+nm+'". path op=list lists them.');`;
}

/**
 * Stroke a path with a round brush of a set size and color, onto a new layer above the active
 * one. It selects a round preset and sets its diameter, then runs the Stroke command with the
 * paintbrush, as the brush-stroke tool does (the DOM's strokePath ignores the brush size). The
 * foreground color and the tool are restored afterwards.
 */
export function strokePathScript(
  path: unknown,
  sizePx: number,
  color: string,
  inPlace = false
): string {
  const [r, g, b] = hexToRgb(color);
  return `${AM}
${findPath(path)}
var L;if(${inPlace}){L=doc.activeLayer;}else{L=doc.artLayers.add();L.name=P.name+' stroke';}
var fg=app.foregroundColor;var tool=null;try{tool=app.currentTool;}catch(e){}
try{
var col=new SolidColor();col.rgb.red=${r};col.rgb.green=${g};col.rgb.blue=${b};app.foregroundColor=col;
app.currentTool='paintbrushTool';
var names=['Hard Round','Soft Round'];
for(var k=0;k<names.length;k++){try{var pr=new ActionReference();pr.putName(c('Brsh'),names[k]);var pd=new ActionDescriptor();pd.putReference(c('null'),pr);executeAction(c('slct'),pd,DialogModes.NO);break;}catch(e1){}}
var sr=new ActionReference();sr.putEnumerated(c('Brsh'),c('Ordn'),c('Trgt'));var sd=new ActionDescriptor();sd.putReference(c('null'),sr);
var si=new ActionDescriptor();si.putUnitDouble(t('masterDiameter'),c('#Pxl'),${sizePx});sd.putObject(c('T   '),c('Brsh'),si);
executeAction(c('setd'),sd,DialogModes.NO);
P.select();
var kr=new ActionReference();kr.putEnumerated(c('Path'),c('Ordn'),c('Trgt'));var kd=new ActionDescriptor();kd.putReference(c('null'),kr);
kd.putClass(c('Usng'),t('paintbrushTool'));executeAction(c('Strk'),kd,DialogModes.NO);
try{P.deselect();}catch(e2){}
}finally{try{app.foregroundColor=fg;}catch(e3){}if(tool!==null){try{app.currentTool=tool;}catch(e4){}}}
return {layer:L.name,path:P.name,size_px:${sizePx}};`;
}

const pathOps: Record<string, Binding> = {
  create: bind('ps_path', async (a, ctx) => {
    const r = (await script(
      ctx,
      pathFromPointsScript(String(a.name), a.points as number[][], a.closed === true, a.handles)
    )) as Args;
    return ok(`Made the path "${String(a.name)}".`, r ?? {});
  }),
  from_selection: bind('ps_path', async (a, ctx) => {
    const r = await must(ctx, 'ps_path', {
      op: 'create_from_selection',
      ...(a.tolerance_px !== undefined ? { tolerance: a.tolerance_px } : {}),
    });
    if (typeof a.name !== 'string') return withFields(r, { path: 'Work Path' });
    const saved = await must(ctx, 'ps_path', { op: 'save', name: a.name });
    return withFields(saved, { path: a.name });
  }),
  to_selection: bind('ps_path', (a, ctx) =>
    ctx.invoke('ps_path', {
      op: 'load_as_selection',
      ...(typeof a.path === 'string' ? { name: a.path } : {}),
      ...(a.combine !== undefined ? { operation: a.combine } : {}),
      ...(a.feather_px !== undefined ? { feather: a.feather_px } : {}),
      ...(a.anti_alias !== undefined ? { anti_alias: a.anti_alias } : {}),
    })
  ),
  clip: bind('ps_path', (a, ctx) =>
    ctx.invoke('ps_path', {
      op: 'set_clipping',
      name: a.path,
      ...(a.flatness !== undefined ? { flatness: a.flatness } : {}),
    })
  ),
  stroke: bind('ps_path', async (a, ctx) => {
    // Another tool, or current_brush, paints with the brush as it is set in Photoshop.
    const other = (a.tool !== undefined && a.tool !== 'brush') || a.current_brush === true;
    if (other && (a.size_px !== undefined || a.color !== undefined)) {
      throw new VerbError(
        `${a.current_brush === true ? 'current_brush' : String(a.tool)} paints with the current brush: leave out size_px and color.`,
        'bad_input',
        { fields: ['size_px', 'color'].filter((k) => a[k] !== undefined) }
      );
    }
    await targetLayer(ctx, a);
    if (other) {
      // The old tool paints the path with that brush tool, on a copy unless apply_to_active_layer.
      const r = await ctx.invoke('ps_path', {
        op: 'stroke',
        ...(typeof a.path === 'string' ? { name: a.path } : {}),
        tool: a.tool ?? 'brush',
        ...(a.in_place !== undefined ? { apply_to_active_layer: a.in_place } : {}),
      });
      const painted = sc(r).target_layer_name;
      return !r.isError && typeof painted === 'string' ? withFields(r, { layer: painted }) : r;
    }
    const r = (await script(
      ctx,
      strokePathScript(
        a.path,
        Number(a.size_px ?? 4),
        String(a.color ?? '#000000'),
        a.in_place === true
      )
    )) as Args;
    return ok(
      a.in_place === true
        ? `Stroked the path onto "${String(r?.layer ?? '')}".`
        : `Stroked the path onto the new layer "${String(r?.layer ?? '')}".`,
      r ?? {}
    );
  }),
  fill: bind(
    'ps_path',
    async (a, ctx) => {
      await targetLayer(ctx, a);
      const inPlace = a.in_place === true;
      const layer = `${typeof a.path === 'string' ? a.path : 'Work Path'} fill`;
      if (!inPlace) await must(ctx, 'ps_create_layer', { name: layer });
      const [red, green, blue] = hexToRgb(a.color ?? '#000000');
      try {
        const r = await must(ctx, 'ps_path', {
          op: 'fill',
          ...(typeof a.path === 'string' ? { name: a.path } : {}),
          color: { red, green, blue },
          ...pick(a, 'opacity'),
          ...(a.blend_mode !== undefined ? { mode: a.blend_mode } : {}),
          ...(a.feather_px !== undefined ? { feather: a.feather_px } : {}),
          ...(a.anti_alias !== undefined ? { anti_alias: a.anti_alias } : {}),
          apply_to_active_layer: true,
        });
        return inPlace ? r : withFields(r, { layer });
      } catch (e) {
        // Nothing filled: the empty layer made for it goes too.
        if (!inPlace) await ctx.invoke('ps_delete_layer', { name: layer });
        throw e;
      }
    },
    { needs: ['ps_create_layer', 'ps_delete_layer'] }
  ),
  list: bind('ps_path', (_a, ctx) => ctx.invoke('ps_path', { op: 'list' })),
  delete: bind('ps_path', (a, ctx) =>
    ctx.invoke('ps_path', {
      op: 'delete',
      ...(typeof a.path === 'string' ? { name: a.path } : {}),
    })
  ),
};

// ── guides ──────────────────────────────────────────────────────────────────

const guideOps: Record<string, Binding> = {
  add: bind('ps_guides', (a, ctx) =>
    ctx.invoke('ps_guides', {
      op: 'add',
      orientation: a.orientation,
      position: a.position_px,
    })
  ),
  layout: bind('ps_guides', (a, ctx) => {
    if (!(Number(a.columns ?? 0) > 0) && !(Number(a.rows ?? 0) > 0)) {
      throw new VerbError('guides layout needs columns or rows of 1 or more.', 'bad_input');
    }
    return ctx.invoke('ps_guides', { op: 'layout', ...pick(a, 'columns', 'rows') });
  }),
  clear: bind('ps_guides', (_a, ctx) => ctx.invoke('ps_guides', { op: 'clear' })),
};

// ── paint ───────────────────────────────────────────────────────────────────

/** paint onto ps_apply_brush_stroke's own fields. */
export function paintArgs(tool: string, a: Args): Args {
  const color = a.color !== undefined ? hexToRgb(a.color) : undefined;
  return {
    tool,
    path: anchorsOf(a.points as number[][], a.handles),
    brush_size: a.size_px,
    ...(color ? { foreground_color: { red: color[0], green: color[1], blue: color[2] } } : {}),
    ...(a.hardness !== undefined ? { hardness_pct: a.hardness } : {}),
    ...(a.opacity !== undefined ? { opacity_pct: a.opacity } : {}),
    ...(a.flow !== undefined ? { flow_pct: a.flow } : {}),
    ...pick(a, 'closed', 'jitter_px'),
    ...(a.brush !== undefined ? { brush_preset: a.brush } : {}),
    ...(a.in_place !== undefined ? { apply_to_active_layer: a.in_place } : {}),
  };
}

const paintTool = (tool: string): Binding =>
  bind('ps_apply_brush_stroke', async (a, ctx: BindContext) => {
    await targetLayer(ctx, a);
    const place = await placeOf(ctx, a);
    const r = await onPixels(ctx, place, (on) =>
      ctx.invoke('ps_apply_brush_stroke', { ...paintArgs(tool, a), ...on })
    );
    return withNote(namedLayer(r, 'target_layer_name'), place.note);
  });

export const photoshopText: AdapterBindings = {
  text: textOps,
  shape: { rectangle: shapeOp, ellipse: shapeOp, line: shapeOp },
  path: pathOps,
  guides: guideOps,
  paint: Object.fromEntries(PAINT_TOOLS.map((t) => [t, paintTool(t)])),
};

/**
 * Photoshop Action Manager descriptors as plain data, both ways. The reader turns a descriptor into
 * a tagged tree; the writer builds the same descriptor back from one. Re-editing an adjustment
 * reads its whole descriptor, changes the keys the call gave, and writes the whole thing back:
 * Photoshop resets or refuses a descriptor set in part (a Brightness/Contrast set without
 * useLegacy turns Legacy on; a Hue/Saturation list set in part fails).
 *
 * Keys and enum values are string ids where Photoshop has one, otherwise `#` and the char id.
 */

/** One value in a descriptor or list. */
export type PsValue =
  | { t: 'd'; v: number }
  | { t: 'i'; v: number }
  | { t: 'I'; v: number }
  | { t: 'b'; v: boolean }
  | { t: 's'; v: string }
  | { t: 'e'; e: string; v: string }
  | { t: 'u'; u: string; v: number }
  | { t: 'c'; v: string }
  | { t: 'o'; c: string; v: PsDesc }
  | { t: 'l'; v: PsValue[] }
  | { t: 'r'; v: PsRefPart[] }
  | { t: 'p'; v: string }
  | { t: 'x'; why: string };

/** One part of a reference, innermost first. */
export type PsRefPart =
  | { f: 'e'; c: string; e: string; v: string }
  | { f: 'n'; c: string; v: string }
  | { f: 'i'; c: string; v: number }
  | { f: 'id'; c: string; v: number }
  | { f: 'c'; c: string }
  | { f: 'p'; c: string; v: string };

export type PsDesc = { [key: string]: PsValue };

/** The ExtendScript side: __dd reads a descriptor, __bd builds one. */
export const DESC_LIB = `
function __nm(id){var s='';try{s=typeIDToStringID(id);}catch(e){}if(s)return s;try{return '#'+typeIDToCharID(id);}catch(e2){return '#????';}}
function __id(n){return n.charAt(0)==='#'?charIDToTypeID(n.substring(1)):stringIDToTypeID(n);}
function __rv(d,k,T){if(T==DescValueType.DOUBLETYPE)return {t:'d',v:d.getDouble(k)};
if(T==DescValueType.INTEGERTYPE)return {t:'i',v:d.getInteger(k)};
if(T==DescValueType.LARGEINTEGERTYPE)return {t:'I',v:d.getLargeInteger(k)};
if(T==DescValueType.BOOLEANTYPE)return {t:'b',v:d.getBoolean(k)};
if(T==DescValueType.STRINGTYPE)return {t:'s',v:d.getString(k)};
if(T==DescValueType.ENUMERATEDTYPE)return {t:'e',e:__nm(d.getEnumerationType(k)),v:__nm(d.getEnumerationValue(k))};
if(T==DescValueType.UNITDOUBLE)return {t:'u',u:__nm(d.getUnitDoubleType(k)),v:d.getUnitDoubleValue(k)};
if(T==DescValueType.CLASSTYPE)return {t:'c',v:__nm(d.getClass(k))};
if(T==DescValueType.OBJECTTYPE)return {t:'o',c:__nm(d.getObjectType(k)),v:__dd(d.getObjectValue(k))};
if(T==DescValueType.LISTTYPE)return {t:'l',v:__dl(d.getList(k))};
if(T==DescValueType.REFERENCETYPE)return {t:'r',v:__dr(d.getReference(k))};
if(T==DescValueType.ALIASTYPE)return {t:'p',v:d.getPath(k).fsName};
return {t:'x',why:String(T)};}
function __dd(d){var o={};for(var i=0;i<d.count;i++){var k=d.getKey(i);o[__nm(k)]=__rv(d,k,d.getType(k));}return o;}
function __dl(l){var a=[];for(var i=0;i<l.count;i++){a.push(__rv(l,i,l.getType(i)));}return a;}
function __dr(r){var a=[];var n=0;while(n<8){var f;try{f=r.getForm();}catch(e){break;}var c=__nm(r.getDesiredClass());
if(f==ReferenceFormType.ENUMERATED)a.push({f:'e',c:c,e:__nm(r.getEnumeratedType()),v:__nm(r.getEnumeratedValue())});
else if(f==ReferenceFormType.NAME)a.push({f:'n',c:c,v:r.getName()});
else if(f==ReferenceFormType.INDEX)a.push({f:'i',c:c,v:r.getIndex()});
else if(f==ReferenceFormType.IDENTIFIER)a.push({f:'id',c:c,v:r.getIdentifier()});
else if(f==ReferenceFormType.PROPERTY)a.push({f:'p',c:c,v:__nm(r.getProperty())});
else a.push({f:'c',c:c});
try{r=r.getContainer();}catch(e){break;}n++;}return a;}
function __pv(d,k,v,isList){
if(v.t==='x')throw new Error('A setting of kind '+v.why+' cannot be written back.');
if(v.t==='d')isList?d.putDouble(v.v):d.putDouble(k,v.v);
else if(v.t==='i')isList?d.putInteger(v.v):d.putInteger(k,v.v);
else if(v.t==='I')isList?d.putLargeInteger(v.v):d.putLargeInteger(k,v.v);
else if(v.t==='b')isList?d.putBoolean(v.v):d.putBoolean(k,v.v);
else if(v.t==='s')isList?d.putString(v.v):d.putString(k,v.v);
else if(v.t==='e')isList?d.putEnumerated(__id(v.e),__id(v.v)):d.putEnumerated(k,__id(v.e),__id(v.v));
else if(v.t==='u')isList?d.putUnitDouble(__id(v.u),v.v):d.putUnitDouble(k,__id(v.u),v.v);
else if(v.t==='c')isList?d.putClass(__id(v.v)):d.putClass(k,__id(v.v));
else if(v.t==='o')isList?d.putObject(__id(v.c),__bd(v.v)):d.putObject(k,__id(v.c),__bd(v.v));
else if(v.t==='l')isList?d.putList(__bl(v.v)):d.putList(k,__bl(v.v));
else if(v.t==='r')isList?d.putReference(__br(v.v)):d.putReference(k,__br(v.v));
else if(v.t==='p')isList?d.putPath(new File(v.v)):d.putPath(k,new File(v.v));}
function __bd(o){var d=new ActionDescriptor();for(var n in o){if(o.hasOwnProperty(n))__pv(d,__id(n),o[n],false);}return d;}
function __bl(a){var l=new ActionList();for(var i=0;i<a.length;i++)__pv(l,0,a[i],true);return l;}
function __br(a){var r=new ActionReference();for(var i=a.length-1;i>=0;i--){var p=a[i];var c=__id(p.c);
if(p.f==='e')r.putEnumerated(c,__id(p.e),__id(p.v));else if(p.f==='n')r.putName(c,p.v);
else if(p.f==='i')r.putIndex(c,p.v);else if(p.f==='id')r.putIdentifier(c,p.v);
else if(p.f==='p')r.putProperty(c,__id(p.v));else r.putClass(c);}return r;}
`;

/** What the adjustment scripts return. */
export type AdjustmentRead =
  | { kind: 'adjustment'; layer: string; cls: string; settings: PsDesc }
  | { kind: 'not_adjustment'; layer: string }
  | { kind: 'none' }
  | { kind: 'ambiguous'; count: number };

/** The selected layer's adjustment: its class (`curves`, `hueSaturation`, ...) and settings. */
const READ_SELECTED = `var __r=new ActionReference();__r.putEnumerated(charIDToTypeID('Lyr '),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
var __l=executeActionGet(__r);var __nmL=__l.getString(charIDToTypeID('Nm  '));
var __k=stringIDToTypeID('adjustment');
if(!__l.hasKey(__k))return {kind:'not_adjustment',layer:__nmL};
var __a=__l.getList(__k);
if(__a.count<1||__a.getType(0)!=DescValueType.OBJECTTYPE)return {kind:'not_adjustment',layer:__nmL};
return {kind:'adjustment',layer:__nmL,cls:__nm(__a.getObjectType(0)),settings:__dd(__a.getObjectValue(0))};`;

/** Read the selected layer's adjustment. Not an adjustment layer: `kind: 'not_adjustment'`. */
export const READ_ADJUSTMENT = `${DESC_LIB}
${READ_SELECTED}`;

/**
 * Find the layer named exactly `name` anywhere in the document (nested too), select it without
 * showing it, and read its adjustment, in one script. No such layer: `kind: 'none'`. Several:
 * `kind: 'ambiguous'` and nothing is selected, since a name alone can't say which is meant (a
 * duplicated group repeats every name in it). Selected by id with `MkVs` false: the DOM's
 * `activeLayer =` (ps_select_layer) turns a hidden layer visible.
 */
export function pickAdjustmentScript(name: string): string {
  return `${DESC_LIB}
${selectByNameScript(name)}
${READ_SELECTED}`;
}

/**
 * The find-and-select step of the pick scripts: returns `kind: 'none'` or `kind: 'ambiguous'`
 * early, otherwise leaves the one layer named `name` selected, hidden or not.
 */
export function selectByNameScript(name: string): string {
  return `${findByNameScript(name)}
var __sr=new ActionReference();__sr.putIdentifier(__L,__ids[0]);
var __sd=new ActionDescriptor();__sd.putReference(charIDToTypeID('null'),__sr);__sd.putBoolean(charIDToTypeID('MkVs'),false);
executeAction(charIDToTypeID('slct'),__sd,DialogModes.NO);`;
}

/**
 * Find the layer named exactly `name` anywhere in the document (nested too), without selecting
 * it: returns `kind: 'none'` or `kind: 'ambiguous'` early, otherwise leaves its id in `__ids[0]`.
 */
export function findByNameScript(name: string): string {
  return `var __want=${JSON.stringify(name)};
var __P=charIDToTypeID('Prpr'),__L=charIDToTypeID('Lyr '),__N=charIDToTypeID('Nm  '),__ID=stringIDToTypeID('layerID');
var __docRef=new ActionReference();__docRef.putEnumerated(charIDToTypeID('Dcmn'),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
var __doc=executeActionGet(__docRef);
var __n=__doc.getInteger(stringIDToTypeID('numberOfLayers'));
var __bg=__doc.getBoolean(stringIDToTypeID('hasBackgroundLayer'));
var __ids=[];
for(var __i=__bg?0:1;__i<=__n;__i++){
var __lr=new ActionReference();__lr.putProperty(__P,__N);__lr.putIndex(__L,__i);
var __ln;try{__ln=executeActionGet(__lr).getString(__N);}catch(e){continue;}
if(__ln!==__want)continue;
var __ir=new ActionReference();__ir.putProperty(__P,__ID);__ir.putIndex(__L,__i);
__ids.push(executeActionGet(__ir).getInteger(__ID));}
if(__ids.length===0)return {kind:'none'};
if(__ids.length>1)return {kind:'ambiguous',count:__ids.length};`;
}

/** Write `settings` whole onto the selected adjustment layer, as class `cls`, and read it back. */
export function writeAdjustmentScript(cls: string, settings: PsDesc): string {
  return `${DESC_LIB}
var __s=new ActionDescriptor();var __w=new ActionReference();
__w.putEnumerated(charIDToTypeID('AdjL'),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
__s.putReference(charIDToTypeID('null'),__w);
__s.putObject(charIDToTypeID('T   '),__id(${JSON.stringify(cls)}),__bd(${JSON.stringify(settings)}));
executeAction(charIDToTypeID('setd'),__s,DialogModes.NO);
${READ_SELECTED}`;
}

/**
 * Two descriptors hold the same settings, numbers compared to 6 decimals: Photoshop stores some
 * values as 32-bit floats, so 0.1 reads back as 0.10000000149.
 */
export function sameSettings(a: PsDesc, b: PsDesc): boolean {
  const round = (_k: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
  return JSON.stringify(a, round) === JSON.stringify(b, round);
}

/** The value at key, if it has the kind asked for. */
export function num(d: PsDesc | undefined, key: string): number | undefined {
  const v = d?.[key];
  return v && (v.t === 'd' || v.t === 'i' || v.t === 'I' || v.t === 'u') ? v.v : undefined;
}

export function bool(d: PsDesc | undefined, key: string): boolean | undefined {
  const v = d?.[key];
  return v?.t === 'b' ? v.v : undefined;
}

export function list(d: PsDesc | undefined, key: string): PsValue[] | undefined {
  const v = d?.[key];
  return v?.t === 'l' ? v.v : undefined;
}

/** A number written back in the same kind it was read (an integer stays an integer). */
export function sameKind(prev: PsValue | undefined, v: number, fallback: 'd' | 'i' = 'd'): PsValue {
  if (prev?.t === 'u') return { t: 'u', u: prev.u, v };
  if (prev?.t === 'i' || (!prev && fallback === 'i')) return { t: 'i', v: Math.round(v) };
  return { t: 'd', v };
}

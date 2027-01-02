// Tools load by family. The model starts with a small core and `load_tools`; every other tool sits in a family it loads
// when a request needs it, and a loaded family stays for the rest of the chat. The system prompt lists every family and
// every tool name (catalogText), so the model always knows what exists, loaded or not.
//
// What is loaded is read from the conversation itself: each load is kept on its tool message (`loaded`). So a saved chat
// reopens with the same tools, and the request a provider caches does not change shape between rounds.
import { TOOL_GROUPS, type ToolGroup } from '../../../../src/core/tool-groups';
import { TOOL_FAMILIES, VERB_FAMILIES } from '../../../../src/verbs/verb-names';
import type { ToolInfo } from './types';
import type { Outcome } from './results';
import type { ChatMsg, ToolSpec } from './types';

/** The app's own tool that loads families. It runs in the app, never in the engine, and changes nothing in a photo. */
export const LOAD_TOOLS = 'load_tools';

export type FamilyId =
  | 'document'
  | 'adjust'
  | 'filter'
  | 'camera_raw'
  | 'select'
  | 'layers'
  | 'masks'
  | 'retouch'
  | 'type'
  | 'check'
  | 'perception'
  | 'design'
  | 'mindsets'
  | 'more';

export interface FamilyInfo {
  id: FamilyId;
  label: string;
  /** One line for the model: what the family is for. */
  purpose: string;
}

/** Every family, in the order the catalog lists them. */
export const FAMILIES: readonly FamilyInfo[] = [
  {
    id: 'document',
    label: 'Document & canvas',
    purpose: 'Open, create, close, save and export files; crop, resize, rotate or flip the canvas; change the image mode; place another image; guides.'
  },
  {
    id: 'adjust',
    label: 'Adjustments',
    purpose:
      'Non-destructive adjustment layers (curves, levels, exposure, brightness/contrast, hue/saturation, color balance, black and white, color lookup and more), tonal changes baked into a layer, and relighting.'
  },
  { id: 'filter', label: 'Filters', purpose: 'Blur, sharpen, noise, distort, stylize and render filters, smart filters, and effects such as a vignette.' },
  {
    id: 'camera_raw',
    label: 'Camera Raw',
    purpose: 'Develop a raw file, and the Camera Raw filter on a layer (white balance, exposure, texture, clarity, dehaze, grain).'
  },
  {
    id: 'select',
    label: 'Selection',
    purpose: 'Select the subject or the sky, or by shape, color or channel; refine, save and load selections; replace the sky.'
  },
  {
    id: 'layers',
    label: 'Layers',
    purpose: 'Create, delete, duplicate, rename, reorder, group, merge, fill, transform and warp layers; layer styles, smart objects and shape layers.'
  },
  { id: 'masks', label: 'Masks & paths', purpose: 'Layer masks, clipping masks, vector masks, paths, and channel math (apply image, calculations).' },
  { id: 'retouch', label: 'Retouch', purpose: 'Remove, patch or move things: content-aware fill, healing and brush strokes.' },
  { id: 'type', label: 'Type', purpose: 'Add and style text.' },
  {
    id: 'check',
    label: 'Check my work',
    purpose: 'Measure instead of eyeballing: histograms, comparing regions, what changed in a layer, a preview of the selection.'
  },
  {
    id: 'perception',
    label: 'Perception',
    purpose: 'Find objects, faces and their features and read the scene, with real coordinates; edits aimed at what was found.'
  },
  { id: 'design', label: 'Design', purpose: 'Designed graphics and layouts (posters, social posts, banners, cards), videos and sound.' },
  {
    id: 'mindsets',
    label: 'Mindsets',
    purpose: "Plan and review an edit with a mindset; the user's own mindsets; a mark-up panel where the user points at a region."
  },
  { id: 'more', label: 'More', purpose: 'Every other tool: the list of capabilities, a problem report, and any tool not sorted into a family.' }
];

const FAMILY_BY_ID = new Map(FAMILIES.map((f) => [f.id, f]));

/** Always loaded in a Photoshop chat (with load_tools): look, orient, undo. */
export const CORE_PS = ['ps_ping', 'ps_overview', 'ps_document', 'ps_get_preview', 'ps_inspect', 'ps_undo', 'ps_redo', 'list_folder'];
/** Always loaded in a GIMP chat (with load_tools). */
export const CORE_GIMP = ['gimp_ping', 'gimp_overview', 'gimp_inspect', 'gimp_get_preview', 'list_folder'];

/**
 * Always loaded on the verb surface (with load_tools and the Help family): open, look, step back, list a folder. The
 * engine's own families sort every other verb.
 */
export const CORE_VERBS = ['open_photo', 'close_photo', 'inspect', 'preview', 'history', 'list_folder'];
/**
 * The engine's families as the chat lists them, in the engine's order: its titles and purposes, kept here as plain data
 * because the engine's catalog brings Node's modules into the webview (the engine-drift test holds them equal). Editing
 * is loaded in parts (EDITING_PARTS); automation and hosting are never offered.
 */
export const VERB_FAMILY_INFO: readonly { id: string; title: string; purpose: string }[] = [
  { id: 'help', title: 'Help', purpose: 'Status, how to call a tool, and reporting a problem: what the server needs to work.' },
  {
    id: 'photos',
    title: 'Photos',
    purpose:
      'Open, view, size and save a photo: open, close, export, folders, undo and checkpoints; new canvas, crop, resize, canvas size, rotate or flip, color mode; inspect, preview, histograms, before/after, mark a spot.'
  },
  {
    id: 'editing',
    title: 'Editing',
    purpose:
      'Change what is in the photo: selections, layers and masks, adjustments and raw development, filters and effects, retouching and objects, relighting and sky replacement.'
  },
  { id: 'design', title: 'Design', purpose: 'Text, shapes, paths, guides, brush strokes and fills; graphics and social formats built from photos.' },
  { id: 'video', title: 'Video and sound', purpose: 'Videos and soundtracks made from photos.' },
  {
    id: 'mindsets',
    title: 'Mindsets and looks',
    purpose: 'Plan and review an edit the way a chosen kind of editor would; edit a set of photos alike; saved looks.'
  },
  { id: 'automation', title: 'Automation', purpose: 'Run several steps in one call, run a recipe over many files, play recorded actions.' },
  { id: 'hosting', title: 'Hosting', purpose: 'Uploads, your photos, sharing and background jobs, where a host offers them.' }
];
const VERB_FAMILY_BY_ID = new Map(VERB_FAMILY_INFO.map((f) => [f.id, f]));

/** The engine's families the chat never offers: its runners (CHAT_DENIED), and hosting, which only Connect serves. */
const NOT_IN_CHAT = new Set(['automation', 'hosting']);

/**
 * The engine's Editing family, loaded in parts: whole, it is most of every tool schema, more than a small local model's
 * context holds. Only the chat splits it; status and the engine keep one Editing family. A new Editing verb with no part
 * here loads with "More editing" until it is given one (the engine-drift test fails until then).
 */
export const EDITING_PARTS: readonly (Omit<CatalogFamily, 'tools'> & { verbs: readonly string[] })[] = [
  {
    id: 'adjustments',
    label: 'Adjustments',
    purpose: 'Adjustment layers (curves, levels, exposure, hue/saturation, color balance and more), relighting, matching one layer to another, and baking an edit into pixels.',
    verbs: ['add_adjustment', 'relight', 'match_layer', 'bake']
  },
  {
    id: 'effects',
    label: 'Filters and effects',
    purpose: 'Blur, sharpen, noise and other filters and effects, smart filters, and managing the filters on a layer.',
    verbs: ['add_effect', 'manage_filters']
  },
  {
    id: 'raw',
    label: 'Raw development',
    purpose: 'Develop a raw file, and raw-style settings (white balance, texture, clarity, dehaze) on a layer.',
    verbs: ['develop']
  },
  {
    id: 'selections',
    label: 'Selections and masks',
    purpose: 'Select the subject, the sky or a region; refine, save and preview selections; layer masks, channel math, and sky replacement.',
    verbs: ['select', 'modify_selection', 'saved_selection', 'selection_preview', 'layer_mask', 'apply_image', 'replace_sky']
  },
  {
    id: 'layers',
    label: 'Layers',
    purpose: 'Create, arrange, transform and warp layers; layer styles, smart objects, and placing another image.',
    verbs: ['layer', 'transform_layer', 'warp_layer', 'layer_style', 'smart_object', 'place_image']
  },
  {
    id: 'retouch',
    label: 'Retouch and objects',
    purpose: 'Remove, heal, recolor or move things, and find the objects in a photo and read its scene with real coordinates.',
    verbs: ['retouch', 'remove_object', 'recolor', 'find_objects', 'read_scene']
  }
];
const EDITING_REST = { id: 'editing', label: 'More editing', purpose: 'Other editing tools.' };
const PART_OF = new Map(EDITING_PARTS.flatMap((p) => p.verbs.map((v) => [v, p.id] as const)));

/** The family the engine gives each tool, by name; only the verb surface's tools carry one. */
export function verbFamilies(tools: readonly Pick<ToolInfo, 'name' | 'family'>[]): Map<string, string> {
  return new Map(tools.flatMap((t) => (t.family ? [[t.name, t.family] as [string, string]] : [])));
}

/** The family of each engine group's tools. Automation has none: the two of it the chat offers (tools.ts) list their own. */
const BY_GROUP: Record<ToolGroup, FamilyId | null> = {
  core: 'more',
  inspect: 'check',
  verify: 'check',
  document: 'document',
  select: 'select',
  select_ai: 'select',
  adjust: 'adjust',
  filter: 'filter',
  retouch: 'retouch',
  layers: 'layers',
  masks: 'masks',
  type: 'type',
  perception: 'perception',
  face: 'perception',
  automation: null,
  mindsets: 'mindsets'
};

/** Tools whose family is not their engine group's, and the Pro tools the public engine source does not group. */
export const FAMILY_OVERRIDES: Record<string, FamilyId> = {
  make_graphic: 'design',
  make_video: 'design',
  make_sound: 'design',
  make_font: 'design',
  // An older module's names for make_graphic and make_video.
  ps_compose: 'design',
  ps_make_video: 'design',
  gimp_compose: 'design',
  ps_apply_camera_raw: 'camera_raw',
  ps_develop_raw: 'camera_raw',
  gimp_develop_raw: 'camera_raw',
  // GIMP's text and retouching sit in its layer group; the chat files them where Photoshop's are.
  gimp_text: 'type',
  gimp_retouch: 'retouch',
  ps_mark_up: 'mindsets',
  gimp_mark_up: 'mindsets'
};

/** The family a tool that is not core belongs to: its override, else its engine group's family, else More. */
export function familyOf(name: string): FamilyId {
  const own = FAMILY_OVERRIDES[name];
  if (own) return own;
  const group = TOOL_GROUPS[name as keyof typeof TOOL_GROUPS] as ToolGroup | undefined;
  return (group && BY_GROUP[group]) || 'more';
}

export interface CatalogFamily {
  /** The id load_tools takes: the chat's own family on the per-editor surface, the engine's on the verb surface. */
  id: string;
  label: string;
  /** One line for the model: what the family is for. */
  purpose: string;
  /** The tools of this family the engine has, in the order it lists them. */
  tools: string[];
}

/** The chat's whole tool set, sorted into core and families. */
export interface ToolCatalog {
  /** Every tool the chat can offer, core first (load_tools last among them), then each family's in catalog order. */
  specs: ToolSpec[];
  /** The names always loaded, load_tools among them. */
  core: ReadonlySet<string>;
  /** The families that have at least one tool, in catalog order. */
  families: CatalogFamily[];
  /** The family of every tool that is not core. */
  familyOf: ReadonlyMap<string, CatalogFamily>;
}

/** The load_tools tool: its one argument names the families, from the ones this chat has. */
export function loadToolsSpec(ids: readonly string[]): ToolSpec {
  return {
    name: LOAD_TOOLS,
    description:
      'Loads tool families so their tools can be called. The core tools are always loaded; your instructions list every family and its tools. Load every family a request needs in one call, before using their tools. A family stays loaded for the rest of the chat.',
    inputSchema: {
      type: 'object',
      properties: {
        families: { type: 'array', items: { type: 'string', enum: [...ids] }, description: 'The families to load, by id.' }
      },
      required: ['families']
    }
  };
}

export interface CatalogOptions {
  /** The chat drives GIMP: its core on the per-editor surface. */
  gimp?: boolean;
  /** The app's own tools that must always be there (the mindset planner Editmamei AI uses). */
  extraCore?: readonly string[];
  /** The verb surface: each tool's family as the engine gives it (verbFamilies). The engine's families are used. */
  verbFamilies?: ReadonlyMap<string, string>;
}

const ENGINE_FAMILY = new Map<string, string>([...VERB_FAMILIES, ...Object.entries(TOOL_FAMILIES)]);

/**
 * A tool's family on the verb surface: the one its listing gives, else the engine's own for that name (a host that
 * serves a tool under its own name may list it without one), else ''.
 */
const familyOnSurface = (name: string, listed: ReadonlyMap<string, string>): string => listed.get(name) ?? ENGINE_FAMILY.get(name) ?? '';

/** The engine's family for a verb, as the chat files it; null for a family the chat never offers. */
function verbFamily(id: string): Omit<CatalogFamily, 'tools'> | null {
  if (NOT_IN_CHAT.has(id)) return null;
  const info = VERB_FAMILY_BY_ID.get(id);
  return { id, label: info?.title ?? id, purpose: info?.purpose ?? '' };
}

/**
 * Sorts the chat's tools (already chosen for the editor, with denied tools left out) into core and families. On the verb
 * surface the families are the engine's, in its order, and the core is the Help family with CORE_VERBS; otherwise
 * they are the chat's own, and the core is the editor's.
 */
export function buildCatalog(specs: readonly ToolSpec[], opts: CatalogOptions = {}): ToolCatalog {
  const verbs = opts.verbFamilies;
  const coreNames = new Set([...(verbs ? CORE_VERBS : opts.gimp ? CORE_GIMP : CORE_PS), ...(opts.extraCore ?? [])]);
  const isCore = (name: string) => coreNames.has(name) || verbs?.get(name) === 'help';
  const core = specs.filter((s) => isCore(s.name));
  const order: Omit<CatalogFamily, 'tools'>[] = verbs
    ? VERB_FAMILY_INFO.map((f) => f.id).flatMap((id) =>
        id === 'editing' ? [...EDITING_PARTS.map(({ id, label, purpose }) => ({ id, label, purpose })), EDITING_REST] : (verbFamily(id) ?? [])
      )
    : FAMILIES.map((f) => ({ id: f.id, label: f.label, purpose: f.purpose }));
  const rest = new Map<string, ToolSpec[]>();
  for (const s of specs) {
    if (isCore(s.name) || s.name === LOAD_TOOLS) continue;
    // A verb with a family the chat does not know, or with none listed and none the engine knows, goes to the last family
    // listed, so it is never lost. A verb of a family the chat never offers (NOT_IN_CHAT) is left out.
    const engineFamily = verbs ? familyOnSurface(s.name, verbs) : '';
    const id = verbs ? (engineFamily === 'editing' ? (PART_OF.get(s.name) ?? 'editing') : verbFamily(engineFamily)?.id) : familyOf(s.name);
    if (verbs && engineFamily && !id) continue;
    const at = id && order.some((f) => f.id === id) ? id : order[order.length - 1].id;
    rest.set(at, [...(rest.get(at) ?? []), s]);
  }
  const families: CatalogFamily[] = order
    .filter((f) => rest.has(f.id))
    .map((f) => ({ ...f, tools: rest.get(f.id)!.map((s) => s.name) }));
  const familyOfName = new Map<string, CatalogFamily>();
  for (const f of families) for (const n of f.tools) familyOfName.set(n, f);
  const load = loadToolsSpec(families.map((f) => f.id));
  return {
    specs: [...core, load, ...families.flatMap((f) => rest.get(f.id)!)],
    core: new Set([...core.map((s) => s.name), LOAD_TOOLS]),
    families,
    familyOf: familyOfName
  };
}

/** The system prompt's part about families: how loading works, and every family with its purpose and tool names. */
export function catalogText(catalog: ToolCatalog): string {
  const core = [...catalog.core].filter((n) => n !== LOAD_TOOLS);
  return [
    `Your tools come in families. The core tools are always loaded: ${core.join(', ')}. Load any other family with ${LOAD_TOOLS} before you use its tools, every family a request needs in one call; a family stays loaded for the rest of the chat. Calling a tool whose family is not loaded only loads the family, and you then call the tool again.`,
    'Every tool below is yours once its family is loaded. Plan with all of them, loaded or not, and never tell the user you cannot do something one of them does.',
    'Families (id: what it is for. Tools):',
    ...catalog.families.map((f) => `- ${f.id}: ${f.purpose} Tools: ${f.tools.join(', ')}.`)
  ].join('\n');
}

/** The tools the conversation has loaded so far (every load kept on a tool message), less any the chat no longer has. */
export function loadedTools(history: readonly ChatMsg[], catalog: ToolCatalog): Set<string> {
  const out = new Set<string>();
  for (const m of history) {
    if (m.role !== 'tool' || !Array.isArray(m.loaded)) continue;
    for (const n of m.loaded) if (catalog.familyOf.has(n)) out.add(n);
  }
  return out;
}

/** The tools the model can call now: core and every loaded tool, in the catalog's order. */
export function toolsNow(catalog: ToolCatalog, loaded: ReadonlySet<string>): ToolSpec[] {
  return catalog.specs.filter((s) => catalog.core.has(s.name) || loaded.has(s.name));
}

/** The families every loaded tool belongs to, as labels in catalog order. */
function loadedLabels(catalog: ToolCatalog, loaded: ReadonlySet<string>): string[] {
  return catalog.families.filter((f) => f.tools.some((n) => loaded.has(n))).map((f) => f.label);
}

/** What a load answers: the tools it made available (to keep on the tool message), and the text for the model. */
export interface LoadOutcome extends Outcome {
  loaded?: string[];
}

const NONE_OFF: ReadonlySet<string> = new Set();
/** A family's tools as the model reads them, without those switched off in this turn (`off`, the loop's moveOn). */
const toolsLine = (f: CatalogFamily, off: ReadonlySet<string>) => f.tools.filter((n) => !off.has(n)).join(', ') || 'every tool is switched off for now';

/** Runs a load_tools call: loads every family it names that this chat has. */
export function runLoadTools(
  args: Record<string, unknown>,
  catalog: ToolCatalog,
  loaded: ReadonlySet<string>,
  off: ReadonlySet<string> = NONE_OFF
): LoadOutcome {
  const asked = Array.isArray(args.families) ? args.families.filter((v): v is string => typeof v === 'string') : typeof args.families === 'string' ? [args.families] : [];
  const ids = catalog.families.map((f) => f.id);
  const found = catalog.families.filter((f) => asked.includes(f.id));
  const unknown = asked.filter((a) => !ids.includes(a));
  if (!found.length) {
    return {
      text: `${asked.length ? `No family is called ${unknown.map((u) => `"${u}"`).join(', ')}.` : '"families" is needed.'} The families are: ${ids.join(', ')}.`,
      images: [],
      isError: true
    };
  }
  const names = found.flatMap((f) => f.tools);
  const after = new Set([...loaded, ...names]);
  const text = [
    `Loaded ${found.map((f) => `${f.label} (${toolsLine(f, off)})`).join('; ')}.${names.every((n) => off.has(n)) ? '' : ' You can call these tools now.'}`,
    unknown.length ? `No family is called ${unknown.map((u) => `"${u}"`).join(', ')}; the families are: ${ids.join(', ')}.` : '',
    `Loaded families: ${loadedLabels(catalog, after).join(', ')}.`
  ]
    .filter(Boolean)
    .join(' ');
  return { text, images: [], isError: false, loaded: names };
}

/**
 * A call to a tool whose family is not loaded: the family is loaded and the call is not run (the model never saw the
 * tool's settings), so the model calls it again.
 */
export function autoLoad(
  name: string,
  catalog: ToolCatalog,
  loaded: ReadonlySet<string>,
  off: ReadonlySet<string> = NONE_OFF
): LoadOutcome | null {
  const f = catalog.familyOf.get(name);
  if (!f) return null;
  if (loaded.has(name)) {
    // Loaded by an earlier call in this same reply: the model had not seen the tool's settings when it wrote this call.
    return { text: `"${name}" was not run: its family, ${f.label}, was loaded in this same reply. Call ${name} again now.`, images: [], isError: true, loaded: [] };
  }
  const after = new Set([...loaded, ...f.tools]);
  return {
    text: `"${name}" was not run: its family, ${f.label}, was not loaded. It is loaded now (${toolsLine(f, off)}), so call ${name} again. Loaded families: ${loadedLabels(catalog, after).join(', ')}.`,
    images: [],
    isError: true,
    loaded: f.tools
  };
}

/** The answer to a tool the chat does not have at all. */
export function unknownToolText(name: string, catalog: ToolCatalog): string {
  return `Unknown tool "${name}". Your instructions list every tool by family; ${LOAD_TOOLS} loads a family (${catalog.families.map((f) => f.id).join(', ')}).`;
}

/** A family's label by id, for the chat's tool card; undefined for an id the app does not know. */
export const familyLabel = (id: string): string | undefined =>
  EDITING_PARTS.find((p) => p.id === id)?.label ??
  (id === EDITING_REST.id ? EDITING_REST.label : VERB_FAMILY_BY_ID.get(id)?.title) ??
  FAMILY_BY_ID.get(id as FamilyId)?.label;

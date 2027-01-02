// One plain-words line for a tool call, for approval cards and the tool cards in the chat. Unknown tools get none
// here; their cards fall back to the tool's readable name (toolTitle).
import { familyLabel } from './families';
import { plansDesign } from './preplan';
import { ADD_PHOTO_TOOL, FIND_PHOTOS_TOOL, GET_PHOTO_TOOL, saysYes } from './tools';
import type { EditorName } from './types';

const ADJUSTMENTS: Record<string, string> = {
  brightness_contrast: 'Brightness/Contrast',
  hue_saturation: 'Hue/Saturation',
  black_and_white: 'Black and White',
  color_balance: 'Color Balance',
  photo_filter: 'Photo Filter',
  channel_mixer: 'Channel Mixer',
  selective_color: 'Selective Color',
  gradient_map: 'Gradient Map',
  color_lookup: 'Color Lookup',
  clarity_dehaze: 'Clarity/Dehaze'
};

/** The arguments each plain-words line reads, by tool name without its editor prefix; a test checks them against the engine. */
export const DESCRIBED_ARGS: Record<string, string[]> = {
  document: ['op', 'name'],
  open_document: ['file_path'],
  close_document: ['save'],
  export: ['format', 'output_path'],
  undo: ['steps'],
  redo: ['steps'],
  add_adjustment_layer: ['type'],
  add_adjustment: ['type'],
  set_layer: ['property', 'opacity', 'visible', 'name'],
  layer_mask: ['op'],
  plan_with_mindset: ['op', 'design', 'document', 'subject', 'story'],
  general_plan: ['design', 'document'],
  edit_checklist: ['documents'],
  check_edit: ['documents'],
  plan_edit: ['op', 'mindset', 'my_mindset', 'job', 'ids', 'document'],
  my_mindset: ['op', 'name', 'default'],
  transform_canvas: ['op', 'degrees', 'orientation'],
  list_folder: ['path', 'find', 'sheet'],
  // The verb surface's names.
  status: [],
  open_photo: ['file_path'],
  close_photo: ['save'],
  preview: [],
  export_photo: ['file_path'],
  history: ['op', 'steps'],
  select: ['mode'],
  transform_image: ['op', 'degrees', 'orientation'],
  load_tools: ['families'],
  tool_guide: ['tool', 'query'],
  make_graphic: ['op'],
  make_font: ['op', 'document', 'font', 'name'],
  new_canvas: ['width', 'height'],
  [FIND_PHOTOS_TOOL]: ['name'],
  [GET_PHOTO_TOOL]: [],
  [ADD_PHOTO_TOOL]: ['file_path']
};

/**
 * A result's text without the engine's line on where the call went ("[PhotoCraft pc:0] (the document is open there)"),
 * which is for the model. It comes first, or last when the call failed.
 */
export const withoutDocumentNote = (text: string): string => text.replace(/^\[[A-Z][A-Za-z ]*(?: [a-z]+:[^\]\s]+)?\] \(.*\)$/m, '').trim();

/** Calls that only look something up for the model: a card shows no result text for one that worked. */
const LOOKUPS = new Set(['status', 'tool_guide', 'load_tools']);

/** Whether a card leaves out the result text of a call that worked, because it only told the model something. */
export const isLookup = (name: string): boolean => LOOKUPS.has(name.replace(/^(ps|gimp)_/, ''));

/** Calls whose picture says it all: a card that has it shows no text beside it. */
export const isLook = (name: string): boolean => ['preview', 'get_preview', 'look', 'look_closer'].includes(name.replace(/^(ps|gimp)_/, ''));

const words = (s: string) => {
  const t = s.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** A tool's name for people when no plain line is written for the call: "ps_select_sky" reads "Select sky". */
export function toolTitle(name: string): string {
  return words(name.replace(/^(ps|gimp)_/, ''));
}

/** The label a tool card shows: the call in plain words, or the tool's readable name. */
export function cardLabel(name: string, args: Record<string, unknown>, ctx: { doc?: string; editor?: EditorName } = {}): string {
  return describeCall(name, args, ctx) ?? toolTitle(name);
}

/** The file name at the end of a path. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Several photos in words, or undefined for one or none. */
const many = (v: unknown): string | undefined => (Array.isArray(v) && v.length > 1 ? `${v.length} photos` : undefined);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/**
 * `doc` is the photo the call acts on when it is known (the last one opened in this chat); `editor` is the
 * editor's name for the wording.
 */
export function describeCall(
  name: string,
  args: Record<string, unknown>,
  ctx: { doc?: string; editor?: EditorName } = {}
): string | null {
  const base = name.replace(/^(ps|gimp)_/, '');
  const editor = ctx.editor ?? 'Photoshop';
  const doc = ctx.doc ?? 'the open photo';
  const op = str(args.op);
  switch (base) {
    case 'ping':
      return `Check that ${editor} is connected`;
    case 'document':
      if (op === 'list') return 'List the open documents';
      if (op === 'activate') return `Switch to ${str(args.name) ?? 'another open document'}`;
      return 'Look at the open documents';
    case 'status':
      return 'Check which editors are connected';
    case 'overview':
      return `Look at what is open in ${editor}`;
    case 'open_photo':
    case 'open_document': {
      const p = str(args.file_path);
      return p ? `Open ${p}` : 'Open a file';
    }
    case 'close_photo':
    case 'close_document':
      return saysYes(args, 'save') ? 'Close the document and save it first' : 'Close the document without saving it';
    case 'preview':
    case 'get_preview':
      return `Take a look at ${doc}`;
    case 'inspect':
      return `Read the details of ${doc}`;
    case 'get_histogram':
      return `Read the brightness histogram of ${doc}`;
    case 'export_photo':
    case 'export': {
      const fmt = str(args.format)?.toUpperCase();
      const out = str(args.output_path) ?? str(args.file_path);
      return `Export ${doc}${fmt ? ' as ' + fmt : ''}${out ? ' to ' + out : ''}`;
    }
    case 'history': {
      // The verb surface's undo and redo are ops of one verb; a checkpoint is a restore point, not a step back.
      if (op !== 'undo' && op !== 'redo') return op === 'checkpoint' ? 'Save a restore point' : 'Step back or forward in the history';
      const n = typeof args.steps === 'number' && args.steps > 1 ? `${args.steps} steps` : 'step';
      return `${op === 'undo' ? 'Undo' : 'Redo'} the last ${n}`;
    }
    case 'undo':
    case 'redo': {
      const n = typeof args.steps === 'number' && args.steps > 1 ? `${args.steps} steps` : 'step';
      return `${base === 'undo' ? 'Undo' : 'Redo'} the last ${n}`;
    }
    case 'add_adjustment_layer':
    case 'add_adjustment': {
      const t = str(args.type);
      return `Add ${t ? 'a ' + (ADJUSTMENTS[t] ?? words(t)) : 'an'} adjustment layer to ${doc}`;
    }
    case 'set_layer': {
      const p = str(args.property);
      if (p === 'opacity' && typeof args.opacity === 'number') return `Set the layer's opacity to ${args.opacity}%`;
      if (p === 'visibility' && typeof args.visible === 'boolean') return `${args.visible ? 'Show' : 'Hide'} the layer`;
      if (p === 'name' && str(args.name)) return `Rename the layer to ${str(args.name)}`;
      return p ? `Change the layer's ${p.replace(/_/g, ' ')}` : 'Change a layer setting';
    }
    case 'select_subject':
      return `Select the main subject of ${doc}`;
    case 'select':
      return str(args.mode) === 'subject' ? `Select the main subject of ${doc}` : 'Change the selection';
    case 'layer_mask':
      return op === 'delete'
        ? 'Remove the layer mask'
        : op === 'apply'
          ? 'Bake the layer mask into the pixels (this discards the hidden part)'
          : op === 'gradient'
            ? 'Fade the layer mask with a gradient'
            : 'Add a layer mask';
    case 'plan_with_mindset':
      if (op === 'review') return `Review the edit on ${doc}`;
      if ((args.design === true || args.design === 'true') && !args.document) return 'Plan a design with a mindset';
      return args.subject || args.story ? `Mark the subject of ${doc}` : `Plan an edit for ${doc} with a mindset`;
    case 'edit_checklist':
      return `List what you asked for on ${many(args.documents) ?? doc}`;
    case 'check_edit':
      return `Check the edit on ${many(args.documents) ?? doc}`;
    case 'general_plan':
      return args.design === true || args.design === 'true' ? 'Plan a design' : `Plan an edit for ${doc}`;
    case 'plan_edit': {
      if (op === 'find') return 'Look for a mindset that fits your request';
      if (op === 'review') {
        return Array.isArray(args.ids) && args.ids.length > 1
          ? `Compare the edits on ${args.ids.length} photos side by side`
          : `Review the edit on ${doc}`;
      }
      const mine = str(args.my_mindset);
      const built = str(args.mindset);
      // A new design is no edit of the photo that is open.
      if (plansDesign(args) && !args.document) {
        return mine ? `Plan a design with your mindset ${mine}` : `Plan a design with ${built ? `the ${words(built).toLowerCase()}` : 'a'} mindset`;
      }
      if (mine) return `Plan an edit for ${doc} with your mindset ${mine}`;
      if (built) return `Plan an edit for ${doc} with the ${words(built).toLowerCase()} mindset`;
      return `Look at the mindsets that could edit ${doc}`;
    }
    case 'my_mindset': {
      const mine = str(args.name);
      const mindset = mine ? `your mindset ${mine}` : 'one of your mindsets';
      if (op === 'list') return 'List your mindsets';
      if (op === 'show') return `Show ${mindset}`;
      if (op === 'delete') return `Delete ${mindset}`;
      if (op === 'save') {
        const use = args.default !== undefined && saysYes(args, 'default') ? ', and use it when you name none' : '';
        return `Save ${mindset}${use} (it replaces one with the same name)`;
      }
      if (op === 'build') return 'Open the form that makes a mindset';
      if (op === 'questions') return 'Read the questions that make a mindset';
      // Not one it knows: the card shows the tool's name, never a harmless line.
      return null;
    }
    case 'transform_image':
    case 'transform_canvas': {
      if (op === 'flip') {
        const o = str(args.orientation);
        return o === 'vertical' || o === 'horizontal' ? `Flip the image ${o}ly` : 'Flip the image';
      }
      if (typeof args.degrees === 'number' && args.degrees !== 0) {
        const d = Math.abs(args.degrees);
        return `Rotate the image ${d}° ${args.degrees > 0 ? 'clockwise' : 'counterclockwise'}`;
      }
      return 'Rotate or flip the whole image';
    }
    case 'list_folder': {
      const p = str(args.path);
      const find = str(args.find);
      const what = find ? `Look for "${find}"` : args.sheet === true ? 'Look at small pictures of the photos' : 'List the files';
      const small = find && args.sheet === true ? ', with small pictures' : '';
      // Only through remote control may the folder be left out: it is then about all that are shared.
      return p ? `${what} in ${p} and the folders inside it${small}` : `${what} in the shared folders${small}`;
    }
    case FIND_PHOTOS_TOOL: {
      const name = str(args.name);
      return name ? `Look for "${name}" in your cloud photos` : 'Look at your cloud photos';
    }
    case GET_PHOTO_TOOL:
      return 'Get the photo from your cloud photos';
    case ADD_PHOTO_TOOL: {
      const p = str(args.file_path);
      return `Add ${p ? baseName(p) : 'a photo'} to your cloud photos`;
    }
    case 'mark_up':
      return `Open the mark-up panel so you can point at part of ${doc}`;
    case 'load_tools': {
      const ids = Array.isArray(args.families) ? args.families.filter((v): v is string => typeof v === 'string') : [];
      const labels = ids.map((id) => familyLabel(id) ?? id);
      if (!labels.length) return 'Get more tools ready';
      const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0];
      return `Get the ${list} tools ready`;
    }
    case 'tool_guide': {
      const tool = str(args.tool);
      const query = str(args.query);
      if (tool) return `Read how to use ${toolTitle(tool).toLowerCase()}`;
      return query ? `Look up a tool for "${query}"` : 'Read the tool guide';
    }
    case 'make_graphic':
      if (op === 'build') return 'Build the design as layers';
      return op === 'preview' ? 'Lay out the design and look at it' : 'Make a graphic';
    case 'draw_font':
    case 'font_from_photo':
      return describeCall('make_font', { op: 'draw', ...(base === 'draw_font' ? {} : { document: '' }) }, ctx);
    case 'change_font':
      return describeCall('make_font', { op: 'change', font: args.font }, ctx);
    case 'save_font':
      return describeCall('make_font', { op: 'save', font: args.font, name: args.name }, ctx);
    case 'my_fonts':
      return describeCall('make_font', { op: 'list' }, ctx);
    case 'make_font': {
      // Where no editor is named there may be no computer either: a chat in a browser.
      const here = ctx.editor ? ' on this computer' : '';
      const font = str(args.font);
      const name = str(args.name);
      if (op === 'guide') return 'Read how to make a font';
      if (op === 'list') return 'List your fonts';
      if (op === 'draw') return args.document === undefined ? 'Draw three versions of a font' : `Draw a font from the lettering in ${doc}`;
      if (op === 'change') return `Change the font${font ? ` ${font}` : ''} and compare it with how it was`;
      if (op === 'save') return `Save the font${name || font ? ` ${name ?? font}` : ''} and make it ready to use${here}`;
      if (op === 'delete') return `Delete ${font ? `your font ${font}` : 'one of your fonts'}${here && ' from this computer'}`;
      // Not one it knows: the card shows the tool's name, never a harmless line.
      return null;
    }
    case 'new_canvas':
    case 'blank_canvas': {
      const w = typeof args.width === 'number' ? args.width : undefined;
      const h = typeof args.height === 'number' ? args.height : undefined;
      return w && h ? `Start a blank canvas, ${w} by ${h} pixels` : 'Start a blank canvas';
    }
    case 'look':
      return `Look at ${doc}`;
    case 'look_closer':
      return `Look closer at part of ${doc}`;
    default:
      return null;
  }
}

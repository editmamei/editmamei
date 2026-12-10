/**
 * pc_* — Editmamei's verbs on PhotoCraft, through PhotoCraft's own MCP server.
 *
 * The AI talks to these; each maps onto a few pinned PhotoCraft command ids (see
 * `backends/photocraft/backend.ts`). What Editmamei adds on top of PhotoCraft's raw
 * `command_run`: curated verbs, AI selections from the engine's local models placed as real
 * selections and layer masks, a history snapshot before multi-step work with rollback on
 * failure, a dialog guard in the person's window, and refusals instead of silent no-ops
 * (an empty selection never becomes an unmasked adjustment).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { encode as encodeJpeg } from 'jpeg-js';
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import {
  ADJUSTMENT_KINDS,
  PhotoCraftBackend,
  PhotoCraftError,
  type AdjustmentKind,
} from '../backends/photocraft/backend.js';
import { decodeJpegBuffer, type DecodedImage } from '../detection/runtime.js';
import { OnnxSamSegmenter } from '../detection/sam-segmenter.js';
import { detectObjects } from '../detection/object-detector.js';

type Args = Record<string, unknown>;

function ok(
  text: string,
  structured: Record<string, unknown>,
  image?: { data: string; mimeType: string }
): ToolResult {
  const content: ToolResult['content'] = [{ type: 'text', text }];
  if (image) content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
  return { content, structuredContent: structured };
}

function fail(e: unknown): ToolResult {
  const message = e instanceof Error ? e.message : String(e);
  const code = e instanceof PhotoCraftError ? e.code : 'error';
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: { error: code, message },
    isError: true,
  };
}

const wrap =
  (fn: (args: Args) => Promise<ToolResult>) =>
  async (args: Args): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      return fail(e);
    }
  };

const documentProp = {
  description: 'Which open document: its index or name (default: the active one).',
  oneOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }],
};

// ---------------------------------------------------------------- image helpers

/** Box-average downscale of an RGBA image so its long side is at most `maxSide`. */
export function downscale(img: DecodedImage, maxSide: number): DecodedImage {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (scale >= 1) return img;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * img.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w));
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += img.data[i];
          g += img.data[i + 1];
          b += img.data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

function jpegBase64(img: DecodedImage, quality = 85): string {
  return Buffer.from(
    encodeJpeg({ width: img.width, height: img.height, data: img.data }, quality).data
  ).toString('base64');
}

/** Lossless 8-bit grayscale PNG (mask → file PhotoCraft opens). */
export function encodeGrayPng(gray: Uint8Array, width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    raw.set(gray.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Export the active document's flattened composite to a temp JPEG and decode it. */
async function compositeOf(pc: PhotoCraftBackend): Promise<DecodedImage> {
  const tmp = pc.writePath('.editmamei', `composite-${process.pid}-${Date.now()}.jpg`);
  mkdirSync(dirname(tmp), { recursive: true });
  try {
    // Bridge mode exports with the app's own JPEG settings and refuses a `quality`.
    await pc.call('doc_export', {
      path: tmp,
      ...(pc.config.mode === 'headless' ? { quality: 95 } : {}),
    });
    return decodeJpegBuffer(readFileSync(tmp));
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** A small JPEG of the composite with the mask tinted red: lets the AI see what it selected. */
function maskOverlay(img: DecodedImage, mask: Uint8Array, maxSide = 640): string {
  const tinted = new Uint8Array(img.data);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (mask[i]) {
      tinted[p] = Math.min(255, tinted[p] * 0.45 + 255 * 0.55);
      tinted[p + 1] = tinted[p + 1] * 0.45;
      tinted[p + 2] = tinted[p + 2] * 0.45;
    }
  }
  return jpegBase64(downscale({ width: img.width, height: img.height, data: tinted }, maxSide), 80);
}

// ---------------------------------------------------------------- shared steps

async function inspectDoc(pc: PhotoCraftBackend): Promise<InspectShape> {
  return (await pc.call<InspectShape>('doc_inspect', {})).data;
}

interface InspectShape {
  name?: string;
  width?: number;
  height?: number;
  mode?: string;
  depth?: number;
  hasSelection?: boolean;
  selectionBounds?: number[] | null;
  history?: string[];
  snapshots?: Array<{ id: number; name: string }>;
  layers?: Array<{
    id: number;
    name: string;
    kind: string;
    visible: boolean;
    opacity: number;
    blend: string;
    hasMask: boolean;
    adjustment?: { kind: string; params: unknown };
  }>;
}

const SAM = new OnnxSamSegmenter();

/** Load a mask PNG (in the write root) into `targetIndex`'s selection, then close the mask. */
async function loadMaskAsSelection(
  pc: PhotoCraftBackend,
  targetIndex: number,
  maskPath: string,
  operation: string
): Promise<void> {
  await pc.call('doc_open', { path: maskPath });
  const s = await pc.session();
  // The mask opens as the newest (and active) document.
  const maskDoc =
    s.documents.find((d) => d.index === s.active && d.index !== targetIndex) ??
    s.documents.filter((d) => d.index !== targetIndex).sort((a, b) => b.index - a.index)[0];
  if (!maskDoc)
    throw new PhotoCraftError('The AI mask did not open in PhotoCraft.', 'command_failed');
  try {
    await pc.activate(targetIndex);
    await pc.command('select.loadSelection', {
      document: maskDoc.index,
      channel: 'composite',
      operation,
    });
  } finally {
    await pc
      .command('file.close', { document: maskDoc.index, save: 'discard' })
      .catch(() => undefined);
    await pc
      .activate(targetIndex > maskDoc.index ? targetIndex - 1 : targetIndex)
      .catch(() => undefined);
  }
}

// ---------------------------------------------------------------- the tools

export function createPhotoCraftTools(pc: PhotoCraftBackend): ToolDefinition[] {
  const pcPing: ToolDefinition = {
    tool: {
      name: 'pc_ping',
      description:
        'Connect to PhotoCraft (an open-source Photoshop-style editor) through its own MCP server and report its version, the mode (bridge = the window the person has open; headless = no window), whether every command Editmamei relies on is present, and the open documents. Call first.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    handler: wrap(async () => {
      const t = Date.now();
      await pc.connect();
      const s = await pc.session();
      const ms = Date.now() - t;
      const contract = pc.missing.length
        ? `missing: ${pc.missing.join(', ')}`
        : 'all pinned commands present';
      return ok(
        `Connected to ${pc.version ?? 'PhotoCraft'} (${pc.config.mode}) in ${ms} ms; ${contract}. ` +
          `${s.documents.length} document(s) open${s.documents.length ? `: ${s.documents.map((d) => `${d.index}: ${d.name} ${d.width}x${d.height}`).join('; ')}` : ''}.`,
        {
          connected: true,
          version: pc.version,
          mode: pc.config.mode,
          contract_ok: pc.missing.length === 0,
          missing_commands: pc.missing,
          active: s.active,
          documents: s.documents,
          write_root: pc.config.writeRoot || null,
        }
      );
    }),
  };

  const pcOpen: ToolDefinition = {
    tool: {
      name: 'pc_open_document',
      description:
        "Open an image or PSD in PhotoCraft and make it active. `path` is relative to PhotoCraft's read folder or absolute inside it.",
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'File to open.' } },
        required: ['path'],
      },
    },
    handler: wrap(async (args) => {
      await pc.ensureNoDialog();
      const r = await pc.call<{ warnings?: string[] }>('doc_open', { path: String(args.path) });
      const s = await pc.session();
      const doc = s.documents.find((d) => d.index === s.active);
      return ok(
        `Opened ${doc?.name ?? args.path} as document ${doc?.index} (${doc?.width}x${doc?.height}).` +
          (r.data?.warnings?.length ? ` Warnings: ${r.data.warnings.join('; ')}` : ''),
        {
          document: doc?.index ?? null,
          name: doc?.name ?? null,
          width: doc?.width,
          height: doc?.height,
          warnings: r.data?.warnings ?? [],
        }
      );
    }),
  };

  const pcInspect: ToolDefinition = {
    tool: {
      name: 'pc_inspect',
      description:
        'Read a PhotoCraft document: size, mode, the layer stack top to bottom (kind, visibility, opacity, blend, mask, adjustment settings), the selection and the history.',
      inputSchema: { type: 'object', properties: { document: documentProp } },
      annotations: { readOnlyHint: true },
    },
    handler: wrap(async (args) => {
      const doc = await pc.target(args.document);
      const d = await inspectDoc(pc);
      const layers = (d.layers ?? []).map((l) => ({
        id: l.id,
        name: l.name,
        kind: l.kind,
        visible: l.visible,
        opacity: Math.round(l.opacity * 100),
        blend: l.blend,
        mask: l.hasMask,
        ...(l.adjustment ? { adjustment: l.adjustment.kind, settings: l.adjustment.params } : {}),
      }));
      return ok(
        `${doc.name}: ${d.width}x${d.height} ${d.mode} ${d.depth}-bit, ${layers.length} layer(s): ` +
          layers
            .map(
              (l) =>
                `${l.name} [${l.adjustment ?? l.kind}${l.mask && !l.adjustment ? ', mask' : ''}]`
            )
            .join(' / ') +
          `. Selection: ${d.hasSelection ? `yes ${JSON.stringify(d.selectionBounds)}` : 'none'}.`,
        {
          document: doc.index,
          name: doc.name,
          width: d.width,
          height: d.height,
          mode: d.mode,
          depth: d.depth,
          layers,
          has_selection: Boolean(d.hasSelection),
          selection_bounds: d.selectionBounds ?? null,
          history: d.history ?? [],
        }
      );
    }),
  };

  const pcSelect: ToolDefinition = {
    tool: {
      name: 'pc_select',
      description:
        "Make a selection in PhotoCraft. method 'object' uses Editmamei's AI (local object detection + segmentation): give `point` [x,y] on the thing, or `box` [x1,y1,x2,y2], or `label` (an everyday object class such as person, car, dog, boat, bird). 'sky' and 'subject' use PhotoCraft's own (classical, non-AI) selection; 'all' and 'none' as named. The result reports how much of the image is selected and, for 'object', returns a red-tinted preview of exactly what was selected. An empty result is refused, never left as a silent whole-image selection. Pixel coordinates are in document pixels.",
      inputSchema: {
        type: 'object',
        properties: {
          document: documentProp,
          method: { type: 'string', enum: ['object', 'sky', 'subject', 'all', 'none'] },
          point: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
          exclude_point: {
            type: 'array',
            items: { type: 'number' },
            minItems: 2,
            maxItems: 2,
            description:
              "Optional point on something NOT to include (method 'object' with `point`).",
          },
          box: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
          label: { type: 'string' },
          operation: {
            type: 'string',
            enum: ['new', 'add', 'subtract', 'intersect'],
            default: 'new',
          },
          feather: {
            type: 'number',
            minimum: 0,
            maximum: 250,
            description: 'Feather radius in px (default 1.5).',
          },
          invert: { type: 'boolean', description: 'Invert the result (select everything else).' },
        },
        required: ['method'],
      },
    },
    handler: wrap(async (args) => {
      const method = String(args.method);
      await pc.ensureNoDialog();
      const doc = await pc.target(args.document);
      const operation = typeof args.operation === 'string' ? args.operation : 'new';
      const feather = typeof args.feather === 'number' ? args.feather : 1.5;
      const t = Date.now();
      let detail: Record<string, unknown> = {};
      let image: { data: string; mimeType: string } | undefined;

      if (method === 'none') {
        const d = await inspectDoc(pc);
        if (d.hasSelection) await pc.command('select.deselect', {});
        return ok('Selection cleared.', { document: doc.index, has_selection: false });
      }
      if (method === 'all') {
        await pc.command('select.all', {});
      } else if (method === 'sky' || method === 'subject') {
        pc.requireCommands([`select.${method}`]);
        const r = await pc.command<{ selected?: boolean; coverage?: number; message?: string }>(
          `select.${method}`,
          {
            mode: operation === 'new' ? 'replace' : operation,
          }
        );
        if (!r?.selected || !(Number(r.coverage ?? 1) > 0)) {
          throw new PhotoCraftError(
            `PhotoCraft's ${method} selection found nothing (${r?.message ?? 'empty'}). Nothing is selected; ` +
              "try method 'object' with a point on it.",
            'command_failed'
          );
        }
        detail = { coverage: r.coverage ?? null, engine: 'photocraft (classical)' };
      } else if (method === 'object') {
        const img = await compositeOf(pc);
        let mask: { mask: Uint8Array; width: number; height: number; iou: number };
        let found: Record<string, unknown>;
        if (Array.isArray(args.box) && args.box.length === 4) {
          mask = await SAM.segment(img, args.box.map(Number) as [number, number, number, number]);
          found = { prompt: 'box', box: args.box };
        } else if (Array.isArray(args.point) && args.point.length === 2) {
          const [x, y] = args.point.map(Number);
          const bg = Array.isArray(args.exclude_point)
            ? [{ x: Number(args.exclude_point[0]), y: Number(args.exclude_point[1]) }]
            : [];
          mask = await SAM.segmentPoints(img, [{ x, y }], bg);
          found = { prompt: 'point', point: [x, y] };
        } else if (typeof args.label === 'string' && args.label.trim()) {
          const want = args.label.trim().toLowerCase();
          const det = await detectObjects('', { threshold: 0.3 }, img);
          const hit = det.objects
            .filter((o) => o.label === want)
            .sort((a, b) => b.confidence - a.confidence)[0];
          if (!hit) {
            const seen = [...new Set(det.objects.map((o) => o.label))];
            throw new PhotoCraftError(
              `No ${want} found in the image${seen.length ? ` (found: ${seen.join(', ')})` : ''}. Give a point on it instead.`,
              'bad_input'
            );
          }
          mask = await SAM.segment(img, hit.bbox as [number, number, number, number]);
          found = {
            prompt: 'label',
            label: want,
            confidence: Number(hit.confidence.toFixed(2)),
            box: hit.bbox.map(Math.round),
          };
        } else {
          throw new PhotoCraftError(
            "method 'object' needs `point`, `box` or `label`.",
            'bad_input'
          );
        }
        let on = 0;
        const gray = new Uint8Array(mask.width * mask.height);
        for (let i = 0; i < gray.length; i++) {
          gray[i] = mask.mask[i] ? 255 : 0;
          on += mask.mask[i];
        }
        if (on === 0)
          throw new PhotoCraftError(
            'The AI found nothing at that spot. Nothing is selected.',
            'command_failed'
          );
        const maskPath = pc.writePath('.editmamei', `mask-${process.pid}-${Date.now()}.png`);
        mkdirSync(dirname(maskPath), { recursive: true });
        writeFileSync(maskPath, encodeGrayPng(gray, mask.width, mask.height));
        try {
          await loadMaskAsSelection(pc, doc.index, maskPath, operation);
        } finally {
          rmSync(maskPath, { force: true });
        }
        image = { data: maskOverlay(img, mask.mask), mimeType: 'image/jpeg' };
        detail = {
          ...found,
          coverage: Number((on / gray.length).toFixed(4)),
          mask_quality: Number(mask.iou.toFixed(3)),
          engine: 'editmamei (local AI)',
        };
      } else {
        throw new PhotoCraftError(`Unknown method ${method}.`, 'bad_input');
      }

      if (feather > 0 && method !== 'all')
        await pc.command('select.modify.feather', { radius: feather });
      if (args.invert === true) await pc.command('select.inverse', {});
      const d = await inspectDoc(pc);
      return ok(
        `Selected (${method}${detail.coverage !== undefined ? `, ${(Number(detail.coverage) * 100).toFixed(1)}% of the image` : ''}` +
          `${args.invert ? ', inverted' : ''}) in ${Date.now() - t} ms. Bounds ${JSON.stringify(d.selectionBounds)}.`,
        {
          document: doc.index,
          method,
          has_selection: Boolean(d.hasSelection),
          selection_bounds: d.selectionBounds ?? null,
          ...detail,
        },
        image
      );
    }),
  };

  const pcAdjust: ToolDefinition = {
    tool: {
      name: 'pc_add_adjustment_layer',
      description:
        'Add a non-destructive adjustment layer in PhotoCraft. `kind` is one of: ' +
        ADJUSTMENT_KINDS.join(', ') +
        ". `settings` are that adjustment's own parameters, e.g. curves {points:[[0,0],[128,150],[255,255]], red:[[...]], green, blue} (0..255); levels {inBlack, gamma, inWhite, outBlack, outWhite}; hueSaturation {hue, saturation, lightness, colorize}; colorBalance {shadows:[cyan-red, magenta-green, yellow-blue], midtones, highlights} (-100..100); vibrance {vibrance, saturation}; exposure {exposure, offset, gamma}; brightnessContrast {brightness, contrast}; photoFilter {color:'#rrggbb', density}. " +
        "`mask`: 'selection' masks the layer to the current selection (refused when there is none), 'none' (default) clears any selection first so the layer covers the whole image.",
      inputSchema: {
        type: 'object',
        properties: {
          document: documentProp,
          kind: { type: 'string', enum: [...ADJUSTMENT_KINDS] },
          settings: { type: 'object', description: "The adjustment's parameters." },
          name: { type: 'string' },
          opacity: { type: 'number', minimum: 0, maximum: 100 },
          blend_mode: {
            type: 'string',
            description: 'normal, multiply, screen, overlay, softLight, color, luminosity, …',
          },
          mask: { type: 'string', enum: ['none', 'selection'], default: 'none' },
        },
        required: ['kind'],
      },
    },
    handler: wrap(async (args) => {
      const kind = String(args.kind) as AdjustmentKind;
      if (!ADJUSTMENT_KINDS.includes(kind))
        throw new PhotoCraftError(`Unknown adjustment kind ${kind}.`, 'bad_input');
      const id = `layer.newAdjustmentLayer.${kind}`;
      pc.requireCommands([id]);
      await pc.ensureNoDialog();
      const doc = await pc.target(args.document);
      const mask = args.mask === 'selection' ? 'selection' : 'none';
      const before = await inspectDoc(pc);
      if (mask === 'selection' && !before.hasSelection) {
        throw new PhotoCraftError(
          "mask: 'selection' but nothing is selected. Select first (pc_select), or use mask: 'none'. Nothing was changed.",
          'bad_input'
        );
      }
      if (mask === 'none' && before.hasSelection) await pc.command('select.deselect', {});
      const settings =
        args.settings && typeof args.settings === 'object' ? (args.settings as Args) : {};
      const params: Args = { ...settings };
      if (typeof args.name === 'string') params.name = args.name;
      if (typeof args.opacity === 'number')
        params.opacity = Math.max(0, Math.min(100, args.opacity)) / 100;
      if (typeof args.blend_mode === 'string') params.mode = args.blend_mode;
      const r = await pc.command<{ layer?: number }>(id, params);
      const after = await inspectDoc(pc);
      const layer = after.layers?.find((l) => l.id === r?.layer);
      return ok(
        `Added ${layer?.name ?? kind} (layer ${r?.layer})${mask === 'selection' ? ', masked to the selection' : ''}.`,
        {
          document: doc.index,
          layer_id: r?.layer ?? null,
          name: layer?.name ?? null,
          kind,
          masked: Boolean(layer?.hasMask && mask === 'selection'),
          applied_settings: layer?.adjustment?.params ?? null,
        }
      );
    }),
  };

  const pcPreview: ToolDefinition = {
    tool: {
      name: 'pc_get_preview',
      description:
        "See the document. view 'image' (default) returns the flattened image as a JPEG, long side `max_side` (default 1024). view 'window' returns a screenshot of the PhotoCraft window (bridge mode) so you see what the person sees, panels included.",
      inputSchema: {
        type: 'object',
        properties: {
          document: documentProp,
          view: { type: 'string', enum: ['image', 'window'], default: 'image' },
          max_side: { type: 'integer', minimum: 128, maximum: 2048 },
        },
      },
      annotations: { readOnlyHint: true },
    },
    handler: wrap(async (args) => {
      const doc = await pc.target(args.document);
      const maxSide = typeof args.max_side === 'number' ? args.max_side : 1024;
      if (args.view === 'window') {
        const r = await pc.call('render_preview', { max_side: maxSide });
        const img = r.images[0];
        if (!img) throw new PhotoCraftError('PhotoCraft returned no screenshot.', 'command_failed');
        return ok(`Window of ${doc.name}.`, { document: doc.index, view: 'window' }, img);
      }
      const img = downscale(await compositeOf(pc), maxSide);
      return ok(
        `${doc.name}, flattened, ${img.width}x${img.height}.`,
        { document: doc.index, view: 'image', width: img.width, height: img.height },
        {
          data: jpegBase64(img),
          mimeType: 'image/jpeg',
        }
      );
    }),
  };

  // Steps the AI may run raw: engine commands that edit the open document. Commands that touch
  // files, preferences, the app or recorded actions go through the dedicated verbs (or not at all).
  const DENIED =
    /^(file\.|app\.|prefs\.|edit\.preferences|edit\.keyboardShortcuts|edit\.colorSettings|actions\.|scripts?\.|droplet|automate\.)/;

  const pcRunSteps: ToolDefinition = {
    tool: {
      name: 'pc_run_steps',
      description:
        "Run several PhotoCraft engine commands in order as one undoable unit. Editmamei takes a history snapshot first; if any step fails, the document is rolled back to that snapshot so no half-done edit is left behind (PhotoCraft's own batch has no rollback). Each step is {id, params}; find ids and their params with pc_list_commands. Commands that touch files, preferences or the app are refused here.",
      inputSchema: {
        type: 'object',
        properties: {
          document: documentProp,
          label: { type: 'string', description: 'A short name for this unit (used in History).' },
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, params: { type: 'object' } },
              required: ['id'],
            },
          },
        },
        required: ['steps'],
      },
    },
    handler: wrap(async (args) => {
      const steps = (Array.isArray(args.steps) ? args.steps : []) as Array<{
        id?: unknown;
        params?: unknown;
      }>;
      if (!steps.length) throw new PhotoCraftError('steps is empty.', 'bad_input');
      await pc.connect();
      const ids = steps.map((s) => String(s.id ?? ''));
      const denied = ids.filter((id) => DENIED.test(id));
      if (denied.length)
        throw new PhotoCraftError(
          `Not allowed in pc_run_steps: ${denied.join(', ')}. Nothing was changed.`,
          'bad_input'
        );
      const unknown = ids.filter((id) => !pc.hasCommand(id));
      if (unknown.length) {
        throw new PhotoCraftError(
          `PhotoCraft has no command ${unknown.join(', ')}. Look ids up with pc_list_commands. Nothing was changed.`,
          'bad_input'
        );
      }
      pc.requireCommands(['history.newSnapshot', 'history.selectSnapshot']);
      await pc.ensureNoDialog();
      const doc = await pc.target(args.document);
      const label =
        typeof args.label === 'string' && args.label.trim() ? args.label.trim() : 'Editmamei steps';
      const snap = await pc.command<{ snapshot: number }>('history.newSnapshot', {
        name: `Before ${label}`,
      });
      const batch = steps.map((s) => ({
        id: String(s.id),
        params: s.params && typeof s.params === 'object' ? s.params : {},
      }));
      type BatchOutcome = {
        completed?: number;
        failed?: number;
        results?: Array<{ ok: boolean; error?: string; result?: unknown }>;
      };
      let outcome: BatchOutcome = {};
      let failure: string | null = null;
      try {
        outcome = (await pc.call<BatchOutcome>('command_batch', { steps: batch })).data ?? {};
        const bad = outcome.results?.findIndex((r) => !r.ok) ?? -1;
        if ((outcome.failed ?? 0) > 0 || bad >= 0) {
          const i = bad >= 0 ? bad : (outcome.completed ?? 0);
          failure = `step ${i + 1} (${batch[i]?.id}) failed: ${outcome.results?.[i]?.error ?? 'unknown error'}`;
        }
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (failure) {
        await pc.command('history.selectSnapshot', { snapshot: snap.snapshot });
        throw new PhotoCraftError(
          `${failure}. Rolled back: the document is as it was before "${label}".`,
          'command_failed'
        );
      }
      return ok(`Ran ${batch.length} step(s) as "${label}" on ${doc.name}.`, {
        document: doc.index,
        completed: outcome.completed ?? batch.length,
        snapshot: snap.snapshot,
        results: outcome.results ?? [],
      });
    }),
  };

  const pcListCommands: ToolDefinition = {
    tool: {
      name: 'pc_list_commands',
      description:
        "Find PhotoCraft engine commands for pc_run_steps. `filter` matches id, label or keywords (e.g. 'blur', 'sharpen', 'vignette'); `id` returns one command's parameter documentation.",
      inputSchema: {
        type: 'object',
        properties: { filter: { type: 'string' }, id: { type: 'string' } },
      },
      annotations: { readOnlyHint: true },
    },
    handler: wrap(async (args) => {
      if (typeof args.id === 'string') {
        const r = await pc.call<
          Array<{
            id: string;
            label: string;
            params: unknown;
            enabled: boolean;
            disabledReason?: string;
          }>
        >('command_list', { id: args.id });
        const row = Array.isArray(r.data) ? r.data[0] : undefined;
        if (!row) throw new PhotoCraftError(`No command ${args.id}.`, 'bad_input');
        return ok(
          `${row.id} (${row.label}): ${typeof row.params === 'string' ? row.params : JSON.stringify(row.params)}`,
          { command: row }
        );
      }
      const r = await pc.call<Array<{ id: string; label: string; enabled: boolean }>>(
        'command_list',
        {
          compact: true,
          filter: typeof args.filter === 'string' ? args.filter : null,
        }
      );
      const rows = (Array.isArray(r.data) ? r.data : [])
        .filter((c) => !DENIED.test(c.id))
        .slice(0, 80);
      return ok(rows.map((c) => `${c.id} — ${c.label}`).join('\n') || 'No match.', {
        commands: rows,
      });
    }),
  };

  const pcExport: ToolDefinition = {
    tool: {
      name: 'pc_export',
      description:
        "Save the document. The extension picks the format: .psd keeps layers and masks; .jpg/.png/.tif/.webp flatten. `path` is relative to Editmamei's PhotoCraft output folder (absolute paths must be inside it). Exporting to .jpg/.png never re-points the open document; saving .psd does (it becomes that file).",
      inputSchema: {
        type: 'object',
        properties: {
          document: documentProp,
          path: { type: 'string' },
          quality: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description:
              "JPEG/WebP quality 1-100 (default 92; headless only, the window uses the app's own export settings).",
          },
        },
        required: ['path'],
      },
    },
    handler: wrap(async (args) => {
      const raw = String(args.path);
      if (!pc.insideWriteRoot(raw))
        throw new PhotoCraftError('path must be inside the PhotoCraft output folder.', 'bad_input');
      const full = /^([a-zA-Z]:[\\/]|\/)/.test(raw) ? raw : pc.writePath(raw);
      mkdirSync(dirname(full), { recursive: true });
      await pc.ensureNoDialog();
      const doc = await pc.target(args.document);
      const isPsd = /\.(psd|psb|pcraft)$/i.test(full);
      const r = await pc.call<{ path?: string; warnings?: string[] }>(
        isPsd ? 'doc_save' : 'doc_export',
        {
          path: full,
          ...(pc.config.mode === 'headless' && /\.(jpe?g|webp)$/i.test(full)
            ? { quality: typeof args.quality === 'number' ? args.quality : 92 }
            : {}),
        }
      );
      return ok(
        `Saved ${doc.name} to ${r.data?.path ?? full}.` +
          (r.data?.warnings?.length ? ` (${r.data.warnings.join('; ')})` : ''),
        {
          document: doc.index,
          path: r.data?.path ?? full,
          warnings: r.data?.warnings ?? [],
        }
      );
    }),
  };

  const pcClose: ToolDefinition = {
    tool: {
      name: 'pc_close_document',
      description:
        'Close a document in PhotoCraft without saving (export first if you need the result).',
      inputSchema: { type: 'object', properties: { document: documentProp } },
    },
    handler: wrap(async (args) => {
      await pc.ensureNoDialog();
      const doc = await pc.target(args.document);
      await pc.command('file.close', { document: doc.index, save: 'discard' });
      return ok(`Closed ${doc.name}.`, { closed: doc.index });
    }),
  };

  const TITLES: Record<string, string> = {
    pc_ping: 'PhotoCraft: connect',
    pc_open_document: 'PhotoCraft: open document',
    pc_inspect: 'PhotoCraft: inspect document',
    pc_select: 'PhotoCraft: select',
    pc_add_adjustment_layer: 'PhotoCraft: add adjustment layer',
    pc_get_preview: 'PhotoCraft: preview',
    pc_run_steps: 'PhotoCraft: run steps (with rollback)',
    pc_list_commands: 'PhotoCraft: list commands',
    pc_export: 'PhotoCraft: save / export',
    pc_close_document: 'PhotoCraft: close document',
  };
  return [
    pcPing,
    pcOpen,
    pcInspect,
    pcSelect,
    pcAdjust,
    pcPreview,
    pcRunSteps,
    pcListCommands,
    pcExport,
    pcClose,
  ].map((d) => ({
    ...d,
    tool: {
      ...d.tool,
      outputSchema: { type: 'object' as const, additionalProperties: true },
      annotations: { ...(d.tool.annotations ?? {}), title: TITLES[d.tool.name] },
    },
  }));
}

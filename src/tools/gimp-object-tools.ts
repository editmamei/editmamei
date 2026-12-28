import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import type { GimpBackend } from '../backends/gimp/backend.js';
import { cutObject, type ObjectPrompt } from '../detection/cut-object.js';
import { decodeJpegBuffer } from '../detection/runtime.js';
import { OnnxSamSegmenter } from '../detection/sam-segmenter.js';
import { encodeGrayPng } from '../editors/photocraft/image.js';
import { Logger } from '../utils/logger.js';
import { validateArgs, type JsonSchemaObject } from '../utils/validate.js';
import { toolGimpErrorResult } from '../utils/tool-helpers.js';
import { GIMP_IMAGE_PROP, GIMP_REGION_PROP, readRender, runGimpTool } from './gimp-shared.js';

/**
 * One object as a saved selection. GIMP has no object selection of its own, so the picture is read
 * out, the local models cut the object from it, and the mask goes back in as a channel. The photo
 * is only read, and nothing leaves the computer.
 */

/** The picture the models look at: the segmenter works at 1024 px, the finder at less. */
const LOOK_PX = 2048;
const logger = new Logger('GimpObjectTools');

const schema: JsonSchemaObject = {
  type: 'object',
  properties: {
    image: GIMP_IMAGE_PROP,
    name: { type: 'string', minLength: 1, description: 'Channel to save the selection in.' },
    region: {
      ...GIMP_REGION_PROP,
      description: `${GIMP_REGION_PROP.description} The box around the object. This, label, subject or sky.`,
    },
    label: {
      type: 'string',
      minLength: 1,
      description: 'The object by name, like "dog". This, region, subject or sky.',
    },
    subject: {
      type: 'boolean',
      description: 'true: what the photo is mainly of. This, region, label or sky.',
    },
    sky: { type: 'boolean', description: 'true: the sky. This, region, label or subject.' },
    which: {
      type: 'string',
      description:
        'label: which one of several: best, a side, a size or a left-to-right index. Default best.',
    },
  },
  required: ['image', 'name'],
};

type Region = { x: number; y: number; width: number; height: number };

function promptOf(a: Record<string, unknown>): ObjectPrompt {
  const r = a.region as Region | undefined;
  if (r) return { box: [r.x, r.y, r.x + r.width, r.y + r.height] };
  if (a.sky) return { sky: true };
  if (a.subject) return { main: true };
  return { label: String(a.label), ...(a.which !== undefined ? { which: String(a.which) } : {}) };
}

async function selectObject(
  gimp: GimpBackend,
  sam: OnnxSamSegmenter,
  cut: typeof cutObject,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(schema, rawArgs);
    const how = [args.region, args.label, args.subject || undefined, args.sky || undefined];
    if (how.filter((v) => v !== undefined).length !== 1) {
      throw new Error('Give region, label, subject or sky, one of the four.');
    }
    await gimp.prepare();
    const at = gimp.tempPath(`object-${randomUUID()}.jpg`);
    const maskAt = gimp.tempPath(`object-${randomUUID()}.png`);
    try {
      // Without the live filters: the object is in the photo itself, and a filter can cost seconds.
      const shown = await gimp.call<{ document_width: number; document_height: number }>(
        'preview',
        { image: args.image, max_px: LOOK_PX, filters: false, out_path: at }
      );
      const o = await cut(
        sam,
        decodeJpegBuffer(await readRender(at)),
        { width: shown.document_width, height: shown.document_height },
        promptOf(args),
        { hair: true }
      );
      await writeFile(maskAt, encodeGrayPng(o.gray, o.width, o.height));
      // The model gives hair and fur a smooth outline, so GIMP redraws that edge.
      const { hair_edge, hair_error, ...saved } = await gimp.call<{
        channel: string;
        fraction: number;
        hair_edge?: boolean;
        hair_error?: string;
      }>('load_mask', {
        image: args.image,
        path: maskAt,
        name: args.name,
        ...(o.hair === undefined ? {} : { hair_px: o.hair }),
      });
      if (hair_error) logger.warn(`GIMP could not redraw an edge along hair: ${hair_error}`);
      return {
        content: [
          {
            type: 'text',
            text: `Object saved as channel "${saved.channel}": ${(saved.fraction * 100).toFixed(1)}% of the image.`,
          },
        ],
        structuredContent: {
          ...saved,
          found: o.found,
          mask_quality: o.quality,
          ...(hair_edge ? { hair_edge_px: o.hair } : {}),
        },
      };
    } finally {
      for (const f of [at, maskAt]) await rm(f, { force: true }).catch(() => undefined);
    }
  } catch (error) {
    return toolGimpErrorResult('Error selecting the object', error);
  }
}

const BOX_ITEMS = { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 } as const;

const cutOutSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    op: {
      type: 'string',
      enum: ['copy', 'measure', 'place'],
      description:
        'copy: the image as it looks, merged into a new image. measure: its size, and the box around what channel selects. place: a part of from_image as a new layer here, masked by channel.',
    },
    image: GIMP_IMAGE_PROP,
    from_image: { ...GIMP_IMAGE_PROP, description: 'place: the image the part comes from.' },
    channel: {
      type: 'string',
      minLength: 1,
      description: 'The saved selection: of image to measure, of from_image to place.',
    },
    keep: {
      ...BOX_ITEMS,
      description: 'place: the part of from_image; measure: look only here. [x, y, width, height].',
    },
    to: { ...BOX_ITEMS, description: 'place: where it goes in image, [x, y, width, height].' },
    name: { type: 'string', description: 'place: the new layer.' },
    parent_group: { type: 'integer', minimum: 1, description: 'place: a group layer’s id.' },
  },
  required: ['op', 'image'],
};

const cutOutTool = (gimp: GimpBackend): ToolDefinition => ({
  tool: {
    name: 'gimp_cut_out',
    description: 'Headless GIMP: carry a selected thing from one image into another, masked.',
    inputSchema: cutOutSchema,
    outputSchema: {
      type: 'object',
      properties: {
        image: { type: 'integer' },
        width: { type: 'integer' },
        height: { type: 'integer' },
        layer: { type: 'string' },
        layer_id: { type: 'integer' },
        x: { type: 'integer' },
        y: { type: 'integer' },
      },
    },
    annotations: {
      title: 'Cut Out (GIMP)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  handler: (rawArgs) =>
    runGimpTool({
      gimp,
      schema: cutOutSchema,
      rawArgs,
      op: 'cut_out',
      successText: (r) => {
        const { layer } = r as { layer?: string };
        return layer ? `Placed "${layer}".` : 'Done.';
      },
      errorPrefix: 'Error cutting out',
    }),
});

export function createGimpObjectTools(
  gimp: GimpBackend,
  deps: { segmenter?: OnnxSamSegmenter; cut?: typeof cutObject } = {}
): ToolDefinition[] {
  // One per backend: it remembers the last picture it read, so a second cut in it is quick.
  let sam = deps.segmenter;
  return [
    {
      tool: {
        name: 'gimp_select_object',
        description:
          'Headless GIMP: save one object as a selection, cut out by a model on this computer: ' +
          'by name, inside a box, the main subject, or the sky.',
        inputSchema: schema,
        outputSchema: {
          type: 'object',
          properties: {
            channel: { type: 'string' },
            selected_pixels: { type: 'number' },
            fraction: { type: 'number' },
            found: { type: 'object' },
            mask_quality: { type: 'number' },
            hair_edge_px: { type: 'number' },
          },
        },
        annotations: {
          title: 'Select Object (GIMP)',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: (args) =>
        selectObject(gimp, (sam ??= new OnnxSamSegmenter()), deps.cut ?? cutObject, args),
    },
    cutOutTool(gimp),
  ];
}

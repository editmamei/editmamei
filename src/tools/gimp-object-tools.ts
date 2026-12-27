import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import type { GimpBackend } from '../backends/gimp/backend.js';
import { cutObject, type ObjectPrompt } from '../detection/cut-object.js';
import { decodeJpegBuffer } from '../detection/runtime.js';
import { OnnxSamSegmenter } from '../detection/sam-segmenter.js';
import { encodeGrayPng } from '../editors/photocraft/image.js';
import { validateArgs, type JsonSchemaObject } from '../utils/validate.js';
import { toolGimpErrorResult } from '../utils/tool-helpers.js';
import { GIMP_IMAGE_PROP, GIMP_REGION_PROP, readRender } from './gimp-shared.js';

/**
 * One object as a saved selection. GIMP has no object selection of its own, so the picture is read
 * out, the local models cut the object from it, and the mask goes back in as a channel. The photo
 * is only read, and nothing leaves the computer.
 */

/** The picture the models look at: the segmenter works at 1024 px, the finder at less. */
const LOOK_PX = 2048;

const schema: JsonSchemaObject = {
  type: 'object',
  properties: {
    image: GIMP_IMAGE_PROP,
    name: { type: 'string', minLength: 1, description: 'Channel to save the selection in.' },
    region: {
      ...GIMP_REGION_PROP,
      description: `${GIMP_REGION_PROP.description} The box around the object. This or label.`,
    },
    label: {
      type: 'string',
      minLength: 1,
      description: 'The object by name, like "dog". This or region.',
    },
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
    if ((args.region === undefined) === (args.label === undefined)) {
      throw new Error('Give region or label, one of the two.');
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
        promptOf(args)
      );
      await writeFile(maskAt, encodeGrayPng(o.gray, o.width, o.height));
      const saved = await gimp.call<{ channel: string; fraction: number }>('load_mask', {
        image: args.image,
        path: maskAt,
        name: args.name,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Object saved as channel "${saved.channel}": ${(saved.fraction * 100).toFixed(1)}% of the image.`,
          },
        ],
        structuredContent: { ...saved, found: o.found, mask_quality: o.quality },
      };
    } finally {
      for (const f of [at, maskAt]) await rm(f, { force: true }).catch(() => undefined);
    }
  } catch (error) {
    return toolGimpErrorResult('Error selecting the object', error);
  }
}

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
          'by name, or inside a box.',
        inputSchema: schema,
        outputSchema: {
          type: 'object',
          properties: {
            channel: { type: 'string' },
            selected_pixels: { type: 'number' },
            fraction: { type: 'number' },
            found: { type: 'object' },
            mask_quality: { type: 'number' },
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
  ];
}

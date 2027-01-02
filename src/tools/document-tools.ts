import { statSync } from 'node:fs';
import { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { PhotoshopConnection } from '../platform/connection.js';
import type { SnippetClient } from '../api/snippet-client.js';
import { runScript } from '../utils/run-script.js';
import { validateArgs, type JsonSchemaObject } from '../utils/validate.js';
import {
  OPEN_DOCUMENT_TIMEOUT_MS,
  OPEN_DOCUMENT_REPROBE_TIMEOUT_MS,
  SAVE_PSD_REPROBE_TIMEOUT_MS,
  getToolTimeoutMs,
  isScriptTimeoutMessage,
} from '../utils/operation-timeouts.js';
import { toolErrorResult, runSnippetTool } from '../utils/tool-helpers.js';
import {
  checkOutputPath,
  recordOutputPath,
  replacesUnwrittenFile,
  requireLocalImagePath,
} from '../utils/local-path.js';
import { purgeSceneChannels } from '../perception/region-precompute.js';
import { Logger } from '../utils/logger.js';

const logger = new Logger('document-tools');

const createDocumentSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    width: {
      type: 'number',
      description: 'Document width in pixels',
      minimum: 1,
      maximum: 30000,
    },
    height: {
      type: 'number',
      description: 'Document height in pixels',
      minimum: 1,
      maximum: 30000,
    },
    resolution: {
      type: 'number',
      description: 'Document resolution in DPI (default: 72)',
      default: 72,
      minimum: 1,
      maximum: 2400,
    },
    color_mode: {
      type: 'string',
      description: 'Color mode (RGB, CMYK, Grayscale)',
      enum: ['RGB', 'CMYK', 'Grayscale'],
      default: 'RGB',
    },
  },
  required: ['width', 'height'],
};

/**
 * The name/id selector shared by ps_close_document and ps_document. Kept in one
 * place so the two can't drift on what "target a document" means.
 *
 * Both consumers are community-tier, so this text may name either of them; it
 * is spliced into ps_document itself, which is why the id guidance points at
 * the op rather than the tool.
 */
const documentTargetProps = {
  name: {
    type: 'string',
    description:
      "Target an open document by its exact Photoshop name, INCLUDING the extension as shown in the tab (e.g. 'portrait.jpg', not 'portrait'). If two open documents share a name the call fails rather than guessing — target by id instead.",
  },
  id: {
    type: 'integer',
    minimum: 1,
    description:
      'Target an open document by its Photoshop document id. Unambiguous — prefer this when names collide.',
  },
} as const;

const closeDocumentSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    save: {
      type: 'boolean',
      description:
        'Whether to save changes before closing. Saving writes over the file the document was opened from, so it is refused when that file was not written in this session and the document has unsaved changes, unless overwrite is true.',
      default: false,
    },
    overwrite: {
      type: 'boolean',
      description:
        "With save: true, allow saving over the document's own file even though it was not written in this session. Pass it only if the user asked to save over their original; otherwise save a copy with ps_save_psd or ps_export to a new name first.",
      default: false,
    },
    ...documentTargetProps,
  },
};

const DOCUMENT_OPS = ['list', 'activate'] as const;

const documentSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    op: {
      type: 'string',
      enum: [...DOCUMENT_OPS],
      description:
        'list: every open document (index, id, name, path, saved, active, dimensions) — safe to call when NOTHING is open, which is the point. activate: make one of them the active document, by name or id.',
    },
    ...documentTargetProps,
  },
  required: ['op'],
};

const openDocumentSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    file_path: {
      type: 'string',
      description:
        "Absolute path to the file to open, on this computer's own drives (network shares are refused).",
    },
    suppress_dialogs: {
      type: 'boolean',
      description:
        'Suppress all PS dialogs during open (raw/HEIC use last-used ACR settings). Default true for pipeline use.',
      default: true,
    },
    bit_depth: {
      type: 'number',
      // 8 and 16 only: Camera Raw's workflow options offer no 32-bit raw open.
      // Measured — asking for 32 opened at 8, so advertising it would promise
      // a depth that never arrives.
      enum: [8, 16],
      description:
        'Open-time bits per channel, RAW sources only. Set this here rather than converting later: ps_convert_image_mode FLATTENS the document, so depth cannot be changed once an edit stack exists. Prefer 16 for anything with heavy gradients (skies, skin, long tonal moves). Ignored for non-raw files, and the returned bits_per_channel always reports what was actually opened.',
    },
  },
  required: ['file_path'],
};

const savePsdSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    output_path: {
      type: 'string',
      description:
        'Absolute output path including filename, ending in .psd, e.g. E:\\Photos\\Edit\\shell_01.psd',
    },
    overwrite: {
      type: 'boolean',
      description:
        'Replace an existing file at output_path that this session did not write. Default false: such a ' +
        'save is refused, so an original is never replaced by accident. Set true only when the user asked ' +
        'to replace that file. A file this session already wrote can be saved over without it.',
      default: false,
    },
    maximize_compatibility: {
      type: 'boolean',
      description: 'Include flattened composite for compatibility with other apps. Default true.',
      default: true,
    },
    keep_scene_channels: {
      type: 'boolean',
      description:
        "Keep the managed scene:* alpha channels ps_read_scene precomputes. Default false — they are DERIVED masks (rebuilt by the next scene read) and each is a full-resolution channel, so baking them into the .psd bloats it badly (~51MB per channel on a 51MP document). Set true only if you want the saved file to carry the masks. The result reports scene_channels_purged either way, so it's never silent. NOTE: the `scene:` channel-name prefix is RESERVED — the purge matches on the prefix alone, so a hand-made channel named e.g. `scene:mine` is deleted along with the derived ones. Name your own channels anything else.",
      default: false,
    },
  },
  required: ['output_path'],
};

const exportJpegSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    output_path: {
      type: 'string',
      description: 'Absolute output path including filename, ending in .jpg.',
    },
    overwrite: {
      type: 'boolean',
      description:
        'Replace an existing file at output_path that this session did not write. Default false: such a ' +
        'save is refused, so an original is never replaced by accident. Set true only when the user asked ' +
        'to replace that file. A file this session already wrote can be saved over without it.',
      default: false,
    },
    quality: {
      type: 'integer',
      description:
        "JPEG quality 0-100 (the Photoshop 'Export As' scale). 100 = maximum. Mapped internally to Photoshop's 0-12 JPEGSaveOptions scripting scale (e.g. 90→11, 100→12).",
      default: 90,
      minimum: 0,
      maximum: 100,
    },
    long_edge_px: {
      type: 'integer',
      description:
        'Resize so the longest edge equals this value. Omit for full resolution. Downscale only.',
      minimum: 64,
      maximum: 30000,
    },
    embed_color_profile: {
      type: 'boolean',
      description: 'Embed color profile in the exported file. Default true.',
      default: true,
    },
    convert_to_srgb: {
      type: 'boolean',
      description: 'Convert to sRGB before export. Default true.',
      default: true,
    },
    ppi: {
      type: 'number',
      description:
        'Print resolution written into the file, in pixels per inch. Pixels are unchanged; this sets the ' +
        'printed size (pixels / ppi), e.g. 10800 x 7200 px at 300 ppi prints 36 x 24 in. Omit to keep the ' +
        "document's own resolution.",
      minimum: 1,
      maximum: 10000,
    },
  },
  required: ['output_path'],
};

const exportPngSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    output_path: {
      type: 'string',
      description: 'Absolute output path including filename, ending in .png.',
    },
    overwrite: {
      type: 'boolean',
      description:
        'Replace an existing file at output_path that this session did not write. Default false: such a ' +
        'save is refused, so an original is never replaced by accident. Set true only when the user asked ' +
        'to replace that file. A file this session already wrote can be saved over without it.',
      default: false,
    },
    transparent_background: {
      type: 'boolean',
      description: 'If true, preserves transparency. If false, flattens onto white. Default false.',
      default: false,
    },
    long_edge_px: {
      type: 'integer',
      description:
        'Resize so the longest edge equals this value. Omit for full resolution. Downscale only.',
      minimum: 64,
      maximum: 30000,
    },
    compression: {
      type: 'integer',
      description: 'PNG compression level 0-9. Lower = larger file, faster. Default 6.',
      default: 6,
      minimum: 0,
      maximum: 9,
    },
    ppi: {
      type: 'number',
      description:
        'Print resolution written into the file, in pixels per inch. Pixels are unchanged; this sets the ' +
        'printed size (pixels / ppi), e.g. 10800 x 7200 px at 300 ppi prints 36 x 24 in. Omit to keep the ' +
        "document's own resolution.",
      minimum: 1,
      maximum: 10000,
    },
  },
  required: ['output_path'],
};

const exportPdfSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    output_path: {
      type: 'string',
      description: 'Absolute output path including filename, ending in .pdf.',
    },
    overwrite: {
      type: 'boolean',
      description:
        'Replace an existing file at output_path that this session did not write. Default false: such a ' +
        'save is refused, so an original is never replaced by accident. Set true only when the user asked ' +
        'to replace that file. A file this session already wrote can be saved over without it.',
      default: false,
    },
    quality: {
      type: 'integer',
      description:
        'Image quality 0-100 for the JPEG-compressed picture inside the PDF. Default 95. Mapped to ' +
        "Photoshop's 0-12 scale.",
      default: 95,
      minimum: 0,
      maximum: 100,
    },
    long_edge_px: {
      type: 'integer',
      description:
        'Resize so the longest edge equals this value. Omit for full resolution. Downscale only.',
      minimum: 64,
      maximum: 30000,
    },
    ppi: {
      type: 'number',
      description:
        'Print resolution written into the file, in pixels per inch. Pixels are unchanged; this sets the ' +
        'printed size (pixels / ppi), e.g. 10800 x 7200 px at 300 ppi prints 36 x 24 in. Omit to keep the ' +
        "document's own resolution.",
      minimum: 1,
      maximum: 10000,
    },
  },
  required: ['output_path'],
};

const EXPORT_FORMATS = ['jpeg', 'png', 'pdf'] as const;

// Consolidated input schema for ps_export (Phase 1, 2026-06-20).
// Merges the JPEG, PNG and PDF schemas; the handler re-validates against the exact
// per-format schema, which is where each format's own quality default applies.
const exportInputSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    format: {
      type: 'string',
      enum: [...EXPORT_FORMATS],
      description:
        'Output format. jpeg: quality 0-100, optional convert_to_srgb + embed_color_profile. ' +
        'png: transparent_background (alpha) or flattened-on-white, compression 0-9. ' +
        'pdf: one flattened page for print, quality 0-100, color profile embedded; the page size is the ' +
        'pixels at ppi. All take output_path (required), optional long_edge_px (downscale only) and ppi.',
    },
    ...exportJpegSchema.properties,
    ...exportPngSchema.properties,
    ...exportPdfSchema.properties,
    output_path: {
      type: 'string',
      description:
        'Absolute output path including filename, ending in the format: .jpg, .png or .pdf.',
    },
    quality: {
      type: 'integer',
      description:
        'jpeg and pdf: quality 0-100 (the Export As scale), mapped to the 0-12 Photoshop scale. ' +
        'Default 90 for jpeg, 95 for pdf.',
      minimum: 0,
      maximum: 100,
    },
  },
  required: ['format', 'output_path'],
};

export function createDocumentTools(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient
): ToolDefinition[] {
  return [
    {
      tool: {
        name: 'ps_create_document',
        description:
          'Create a new empty Photoshop document with given dimensions, resolution, and color mode. Returns the new document id and name plus active context. Use this when starting from scratch; prefer ps_open_document to load an existing file.',
        inputSchema: createDocumentSchema,
        outputSchema: {
          type: 'object',
          properties: {
            id: { type: 'number' },
            name: { type: 'string' },
            context: { type: 'object' },
          },
        },
        annotations: {
          title: 'Create New Document',
          idempotentHint: false,
        },
      },
      handler: async (args) => createDocument(connection, snippetClient, args),
    },
    {
      tool: {
        name: 'ps_document',
        description:
          "See and steer WHICH documents are open, without touching their content. op=list answers 'what is open, which one is active, and does it have unsaved changes' — and it is the one document tool that works when nothing is open at all, so it is the recovery read after a 'No document is open' failure. op=activate switches the active document by name or id, which is how you fix having edited the wrong one. Read-only with respect to pixels; use ps_open_document to load a file and ps_close_document to close one.",
        inputSchema: documentSchema,
        outputSchema: {
          type: 'object',
          properties: {
            op: { type: 'string' },
            count: { type: 'number' },
            documents: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'number' },
                  id: { type: 'number' },
                  name: { type: 'string' },
                  path: {
                    type: ['string', 'null'],
                    description: 'Absolute path, or null for a document never saved to disk.',
                  },
                  saved: {
                    type: ['boolean', 'null'],
                    description:
                      'False when the document has unsaved changes. Null when Photoshop would not report it.',
                  },
                  active: { type: 'boolean' },
                  width_px: { type: ['number', 'null'] },
                  height_px: { type: ['number', 'null'] },
                },
              },
            },
            activated: { type: 'boolean' },
            id: { type: 'number' },
            name: { type: 'string' },
            context: { type: 'object' },
          },
          required: ['op'],
        },
        annotations: {
          title: 'List / Activate Documents',
          // No readOnlyHint: op=activate changes which document every
          // subsequent tool call targets. Pixels are untouched, but a host that
          // auto-approves read-only tools must not run this unprompted.
          idempotentHint: true,
        },
      },
      handler: async (args) => documentOp(connection, snippetClient, args),
    },
    {
      tool: {
        name: 'ps_close_document',
        description:
          'Close a Photoshop document — the active one by default, or a specific one by name or id. Destructive if save=false and the document has unsaved changes. save=true writes over the file the document was opened from, so it is refused when that file was not written in this session (unless overwrite=true, for when the user asked to replace their original). If two open documents share the requested name the call fails rather than guessing. Returns the closed document name plus a fresh context block (which document, if any, is active afterwards).',
        inputSchema: closeDocumentSchema,
        outputSchema: {
          type: 'object',
          properties: {
            closed: { type: 'boolean' },
            saved: { type: 'boolean' },
            closedName: { type: 'string' },
            context: { type: 'object' },
          },
        },
        annotations: {
          title: 'Close Document',
          destructiveHint: true,
          idempotentHint: true,
        },
      },
      handler: async (args) => closeDocument(connection, snippetClient, args),
    },
    {
      tool: {
        name: 'ps_open_document',
        description:
          'Open a file from disk into Photoshop with all dialogs suppressed (uses last-used Camera Raw settings for raw/HEIC). Returns document name, dimensions, color mode, and whether the source was a raw format. `is_raw_source` is workflow-critical, not a passive status field: when true, the first edit should be a Camera Raw develop pass on the base smart object (via a camera-raw develop tool, if one is registered in tools/list) — NOT stacked tonal adjustment layers. Use this in the pipeline to load Inbox files for editing. If the file is ALREADY open, its existing document is activated rather than opened a second time — `already_open: true` says so, and any edits made to it are still there (Photoshop would otherwise open a duplicate with a fresh Background, which silently strands prior work).',
        inputSchema: openDocumentSchema,
        outputSchema: {
          type: 'object',
          properties: {
            message: {
              type: 'string',
              description: 'Present when a timed-out open turned out to have completed.',
            },
            success: { type: 'boolean' },
            document_name: { type: 'string' },
            width_px: { type: 'number' },
            height_px: { type: 'number' },
            resolution: { type: 'number' },
            color_mode: { type: 'string' },
            bits_per_channel: { type: 'number' },
            is_raw_source: {
              type: 'boolean',
              description:
                'True when the source file was a raw capture (DNG/NEF/CR3/ARW/…). Workflow-critical: the open used last-used/default Camera Raw settings, so no deliberate develop has happened yet. When true, run the Camera Raw develop pass FIRST (via a camera-raw develop tool, if registered) for global tone/color — before any tonal adjustment layers — unless the user explicitly directs otherwise.',
            },
            already_open: { type: 'boolean' },
            file_path: { type: 'string' },
            bit_depth_warning: {
              type: 'string',
              description:
                'Present only when a requested bit_depth was not what the document actually opened at — because the file is not a raw source, or Photoshop declined the requested depth. Absent means bits_per_channel is what you asked for.',
            },
            context: { type: 'object' },
          },
          required: ['success'],
        },
        annotations: {
          title: 'Open Document (pipeline)',
          openWorldHint: true,
          idempotentHint: false,
        },
      },
      handler: async (args) => openDocumentPipeline(connection, snippetClient, args),
    },
    {
      tool: {
        name: 'ps_save_psd',
        description:
          'Save the active document as a layered PSD to the given path. Saves as a copy, so the working document is unmodified and unrenamed. Use this in the pipeline to land an editable PSD into the Edit folder.',
        inputSchema: savePsdSchema,
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            saved_to: { type: 'string' },
            document_name: { type: 'string' },
            layers: { type: 'number' },
            reprobed: {
              type: 'boolean',
              description:
                'Present when the save outran its time budget and a follow-up check confirmed the file was written. document_name, layers and context are absent then.',
            },
            bytes: {
              type: 'number',
              description: 'Size of the written file. Present only with reprobed.',
            },
            scene_channels_purged: { type: 'number' },
            context: { type: 'object' },
          },
          required: ['success'],
        },
        annotations: {
          title: 'Save PSD Copy (pipeline)',
          destructiveHint: true,
          openWorldHint: true,
          idempotentHint: true,
        },
      },
      handler: async (args) => savePsdPipeline(connection, snippetClient, args),
    },
    {
      tool: {
        name: 'ps_export',
        description:
          'Export the active document to a flattened file — JPEG, PNG or PDF, chosen via `format`. Operates on a duplicate, so the working document is unchanged. Optionally downscales so the long edge equals long_edge_px. ppi sets the print resolution without resampling (a 10800 x 7200 px poster at 300 ppi prints 36 x 24 in). JPEG: quality 0-100 (Export As scale), optional sRGB convert + profile embed. PNG: transparent background (alpha preserved) or flattened onto white, compression 0-9. PDF: one page for print, quality 0-100.',
        inputSchema: exportInputSchema,
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            exported_to: { type: 'string' },
            width_px: { type: 'number' },
            height_px: { type: 'number' },
            quality: { type: 'number' },
            quality_ps_scale: { type: 'number' },
            transparent: { type: 'boolean' },
            ppi: { type: 'number' },
            print_width_in: { type: 'number' },
            print_height_in: { type: 'number' },
            context: { type: 'object' },
          },
          required: ['success'],
        },
        annotations: {
          title: 'Export Image (pipeline)',
          destructiveHint: true,
          openWorldHint: true,
          idempotentHint: true,
        },
      },
      handler: async (args) => exportImage(connection, snippetClient, args),
    },
  ];
}

// Dispatch the consolidated export tool to the per-format handler. `format` is
// stripped so the delegate validates only its own params.
async function exportImage(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  const format = rawArgs.format;
  const { format: _omit, ...rest } = rawArgs;
  switch (format) {
    case 'jpeg':
      return exportJpegPipeline(connection, snippetClient, rest);
    case 'png':
      return exportPngPipeline(connection, snippetClient, rest);
    case 'pdf':
      return exportPdfPipeline(connection, snippetClient, rest);
    default:
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: unknown export format "${String(format)}". Allowed: ${EXPORT_FORMATS.join(', ')}.`,
          },
        ],
        isError: true,
      };
  }
}

async function createDocument(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  return runSnippetTool({
    connection,
    snippetClient,
    rawArgs,
    schema: createDocumentSchema,
    snippet: 'newDocument',
    errorPrefix: 'Error creating document',
    params: (args) => {
      const colorMode = args.color_mode as string;
      const colorModeMap: Record<string, string> = {
        RGB: 'NewDocumentMode.RGB',
        CMYK: 'NewDocumentMode.CMYK',
        Grayscale: 'NewDocumentMode.GRAYSCALE',
      };

      // The schema's enum gate normally rejects unknown values upstream of
      // this point, so a missing map entry indicates the enum and the map
      // have drifted apart. Throw loudly instead of the previous `|| RGB`
      // silent fallback, which would have a future enum extension produce
      // RGB documents for, say, `Lab` instead of erroring at PR time.
      const mappedMode = colorModeMap[colorMode];
      if (!mappedMode) {
        throw new Error(
          `colorModeMap missing entry for "${colorMode}" — schema enum and ` +
            `internal mapping have drifted. Update src/tools/document-tools.ts.`
        );
      }

      return {
        width: args.width as number,
        height: args.height as number,
        resolution: args.resolution as number,
        colorMode: mappedMode,
      };
    },
    successText: (_result, args) =>
      `Document created: ${args.width as number}x${args.height as number}px at ${args.resolution as number}dpi (${args.color_mode as string})`,
  });
}

/** Forward only the selector keys the caller actually supplied. An explicit
 *  `undefined` would still be a present key on the Go side, which flips
 *  closeDocument from "close the active document" to "resolve a target". */
function documentTargetArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof args.name === 'string' && args.name !== '') out.name = args.name;
  if (typeof args.id === 'number') out.id = args.id;
  return out;
}

/**
 * An empty-string name is a caller bug, not "no target" — and on a DESTRUCTIVE
 * op the difference is the whole ballgame: silently dropping it downgrades
 * "close the document I named" to "close whatever is active", which is how an
 * agent that computed a name from a failed lookup closes the user's working
 * document instead. Returns an error message, or null when the args are fine.
 */
function emptySelectorError(args: Record<string, unknown>): string | null {
  if (typeof args.name === 'string' && args.name === '') {
    return 'name was an empty string. Pass a real document name, or omit name entirely to act on the active document.';
  }
  return null;
}

interface DocumentListing {
  index: number;
  id: number;
  name: string;
  path: string | null;
  saved: boolean | null;
  active: boolean;
  width_px: number | null;
  height_px: number | null;
}

async function documentOp(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  // Set per-op so a failure names the operation the caller actually asked for —
  // "Error reading documents: No open document matches name …" points debugging
  // at the wrong place.
  let errorPrefix = 'Error reading documents';
  try {
    const args = validateArgs(documentSchema, rawArgs);
    const op = args.op as (typeof DOCUMENT_OPS)[number];
    const target = documentTargetArgs(args);

    if (op === 'activate') {
      errorPrefix = 'Error activating document';
      const empty = emptySelectorError(args);
      if (empty !== null) return toolErrorResult(errorPrefix, new Error(empty));
      if (Object.keys(target).length === 0) {
        return toolErrorResult(
          errorPrefix,
          new Error('op=activate needs a name or an id. Call op=list to see what is open.')
        );
      }
      const script = await snippetClient.build('activateDocument', target);
      const result = (await runScript(connection, script)) as {
        id: number;
        name: string;
        context?: Record<string, unknown>;
      };
      return {
        content: [{ type: 'text' as const, text: `Activated "${result.name}" (id ${result.id}).` }],
        structuredContent: {
          op,
          activated: true,
          id: result.id,
          name: result.name,
          context: result.context,
        },
      };
    }

    const script = await snippetClient.build('listDocuments', {});
    const result = (await runScript(connection, script)) as {
      count: number;
      documents: DocumentListing[];
      context?: Record<string, unknown>;
    };
    const docs = result.documents ?? [];
    // The empty case is a real answer, not an error: "nothing is open" is what
    // the caller came here to find out after a "No document is open" failure.
    const summary = docs.length
      ? `${docs.length} open document(s): ${docs
          .map(
            (d) =>
              `${d.name} (id ${d.id}${d.active ? ', ACTIVE' : ''}${d.saved === false ? ', unsaved changes' : ''})`
          )
          .join('; ')}.`
      : 'No documents are open in Photoshop. Open one with ps_open_document, or create one with ps_create_document.';

    return {
      content: [{ type: 'text' as const, text: summary }],
      structuredContent: {
        op,
        count: docs.length,
        documents: docs,
        context: result.context,
      },
    };
  } catch (error) {
    return toolErrorResult(errorPrefix, error);
  }
}

/**
 * The open document a close with these target args would act on, read from the document
 * listing: the one with that id, the single one with that name, or the active one. `doc` is
 * null when there is no single match, which the close itself then reports; `count` is how many
 * documents are open.
 */
async function resolveCloseTarget(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  target: Record<string, unknown>
): Promise<{ doc: DocumentListing | null; count: number }> {
  const script = await snippetClient.build('listDocuments', {});
  const result = (await runScript(connection, script)) as { documents?: DocumentListing[] };
  const docs = Array.isArray(result?.documents) ? result.documents : [];
  let matches: DocumentListing[];
  if (typeof target.id === 'number') matches = docs.filter((d) => d.id === target.id);
  else if (typeof target.name === 'string') matches = docs.filter((d) => d.name === target.name);
  else matches = docs.filter((d) => d.active);
  return { doc: matches.length === 1 ? matches[0] : null, count: docs.length };
}

async function closeDocument(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(closeDocumentSchema, rawArgs);
    const save = args.save as boolean;

    const empty = emptySelectorError(args);
    if (empty !== null) return toolErrorResult('Error closing document', new Error(empty));

    let target = documentTargetArgs(args);
    if (save && args.overwrite !== true) {
      // Closing with save writes over the document's own file, so it follows the same rule as
      // ps_save_psd: no replacing a file this session did not write unless the user asked.
      const { doc, count } = await resolveCloseTarget(connection, snippetClient, target);
      if (doc === null && count > 0 && Object.keys(target).length === 0) {
        // Documents are open but none reads as active, so the file can't be checked.
        return toolErrorResult(
          'Error closing document',
          new Error(
            "Couldn't tell which document is active, so saving was not checked. Name the document " +
              'with name or id (ps_document op=list shows them), then close it.'
          )
        );
      }
      if (doc !== null) {
        if (doc.saved !== true && doc.path !== null && replacesUnwrittenFile(doc.path)) {
          return toolErrorResult(
            'Error closing document',
            new Error(
              `"${doc.name}" has unsaved changes, and saving would write over "${doc.path}", which was ` +
                'not written in this session. Save a copy to a new name with ps_save_psd or ps_export ' +
                'and then close with save: false, or pass overwrite: true only if the user asked to ' +
                'replace their original.'
            )
          );
        }
        // Close exactly the document that was checked.
        target = { id: doc.id };
      }
    }

    const script = await snippetClient.build('closeDocument', {
      save,
      ...target,
    });
    const result = (await runScript(connection, script)) as {
      closed: boolean;
      closedName?: string;
      context?: Record<string, unknown>;
    };

    return {
      content: [
        {
          type: 'text' as const,
          text: save ? 'Document closed and saved' : 'Document closed without saving',
        },
      ],
      structuredContent: {
        closed: true,
        saved: save,
        closedName: result.closedName,
        context: result.context,
      },
    };
  } catch (error) {
    return toolErrorResult('Error closing document', error);
  }
}

/**
 * Phase 3b — post-timeout success re-probe. Fires ONLY when
 * openDocumentPipeline's own runScript() rejected with a timeout: the
 * script runner's child was killed, but Photoshop is a SEPARATE process
 * that keeps executing the JSX it already received — a large RAW file's
 * first Camera Raw engine init routinely exceeds the wrapper's budget while
 * the open itself still completes (state is left clean either way — the
 * wrapper's `finally` restores units/dialogs, and the script queue is
 * strictly serialized, so a post-timeout re-probe is safe). Runs a short,
 * separately-bounded probe that walks app.documents (never trusting
 * app.activeDocument — the just-opened doc is often not the active one) and
 * matches on fullName.fsName (never d.name, which would false-succeed
 * against an unrelated same-named already-open file).
 *
 * Returns the probe's success payload (shaped like a normal open response)
 * when the file is found open, or null when the probe itself times out /
 * errors, or completes but doesn't find the file — a genuine failure, so the
 * caller falls back to the original timeout error rather than a false
 * positive. 'restarted' when another Photoshop answers than the one that was
 * opening the file.
 */
async function reprobeOpenDocument(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  filePath: string
): Promise<Record<string, unknown> | 'restarted' | null> {
  try {
    const probeScript = await snippetClient.build('probeOpenDocument', { filePath });
    const after = await connection.waitForEnd(OPEN_DOCUMENT_REPROBE_TIMEOUT_MS);
    if (after === 'restarted') return after;
    if (after !== 'ended') return null;
    const result = (await runScript(connection, probeScript, OPEN_DOCUMENT_REPROBE_TIMEOUT_MS)) as {
      success?: boolean;
    } & Record<string, unknown>;
    return result.success ? result : null;
  } catch {
    return null;
  }
}

async function openDocumentPipeline(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  // Hoisted out of the try so the catch block can reach it for the re-probe.
  // Stays undefined if validateArgs throws, which correctly keeps the
  // re-probe from firing on a validation error.
  let filePath: string | undefined;
  try {
    const args = validateArgs(openDocumentSchema, rawArgs);
    filePath = requireLocalImagePath('file_path', args.file_path);
    const suppressDialogs = args.suppress_dialogs as boolean;
    const bitDepth = args.bit_depth as number | undefined;

    const script = await snippetClient.build('openDocumentPipeline', {
      filePath,
      suppressDialogs,
      rawBits: bitDepth ?? 0,
    });
    const result = await runScript(connection, script, OPEN_DOCUMENT_TIMEOUT_MS);

    // A requested depth is a request, not a promise: it only applies to raw
    // sources, and the snippet falls back to a plain open if the host rejects
    // the Camera Raw workflow options. Report the gap instead of letting the
    // caller assume 16-bit it did not get.
    const payload = result as Record<string, unknown>;
    if (bitDepth !== undefined && typeof payload.bits_per_channel === 'number') {
      if (payload.bits_per_channel !== bitDepth) {
        payload.bit_depth_warning = payload.is_raw_source
          ? `Requested ${bitDepth}-bit but Photoshop opened ${payload.bits_per_channel}-bit.`
          : `bit_depth applies to RAW sources only; this file opened at ${payload.bits_per_channel}-bit.`;
      }
    }

    return {
      content: [
        {
          type: 'text' as const,
          text: `Document opened:\n${JSON.stringify(result, null, 2)}`,
        },
      ],
      structuredContent: result as Record<string, unknown>,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (filePath !== undefined && isScriptTimeoutMessage(message)) {
      const reprobed = await reprobeOpenDocument(connection, snippetClient, filePath);
      if (reprobed === 'restarted') {
        return toolErrorResult(
          'Error opening document',
          new Error(
            `the open timed out after ${OPEN_DOCUMENT_TIMEOUT_MS}ms, and Photoshop has been started again ` +
              'since. Check which documents are open before you go on.',
            { cause: error }
          )
        );
      }
      if (reprobed) {
        const note =
          `Document opened (the open exceeded the ${OPEN_DOCUMENT_TIMEOUT_MS}ms budget and was ` +
          `reported as a timeout, but a post-timeout check confirmed it actually completed)`;
        return {
          content: [
            { type: 'text' as const, text: `${note}:\n${JSON.stringify(reprobed, null, 2)}` },
          ],
          structuredContent: { ...reprobed, message: note },
        };
      }
    }

    return toolErrorResult('Error opening document', error);
  }
}

/**
 * Post-timeout check for `ps_save_psd`, the save-side twin of
 * `reprobeOpenDocument`. A timeout kills the wrapper, not Photoshop, which
 * goes on writing the file. Once Photoshop answers again it has finished (it
 * runs one script at a time); the file is then checked on disk, so no path is
 * ever spliced into a script. It counts as saved only if it is
 * non-empty and was modified after the save started, which rules out an older
 * copy at the same path (an overwrite, or an earlier save this session).
 *
 * Returns a success result, or null when Photoshop does not answer, or
 * the file is missing, empty or stale; the caller then reports the original
 * timeout error. 'restarted' when another Photoshop answers than the one that
 * was writing: the file can be there and hold only a part.
 */
async function reprobeSavedPsd(
  connection: PhotoshopConnection,
  outputPath: string,
  startedAt: number
): Promise<ToolResult | 'restarted' | null> {
  const after = await connection.waitForEnd(SAVE_PSD_REPROBE_TIMEOUT_MS);
  if (after === 'restarted') return after;
  if (after !== 'ended') return null;
  let size: number;
  let modifiedMs: number;
  try {
    const stats = statSync(outputPath);
    if (!stats.isFile()) return null;
    size = stats.size;
    modifiedMs = stats.mtimeMs;
  } catch {
    return null;
  }
  // 2s of slack: FAT and exFAT drives store modification times to the nearest 2 seconds.
  if (size === 0 || modifiedMs < startedAt - 2_000) return null;

  const payload = { success: true, saved_to: outputPath, bytes: size, reprobed: true };
  return {
    content: [
      {
        type: 'text' as const,
        text:
          `PSD saved (the save ran past the ${getToolTimeoutMs('ps_save_psd')}ms budget and was reported as a ` +
          `timeout, but a post-timeout check confirmed the file was written):\n` +
          JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
  };
}

async function savePsdPipeline(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  // Validate BEFORE the purge, and read the OPT-OUT off the validated result.
  //
  // Ordering: the purge is a real, user-visible mutation of the OPEN document
  // (it deletes channels), so running it ahead of validation destroyed derived
  // state on behalf of a save that was then rejected for a malformed
  // output_path. Note this only orders schema-level rejection — a well-formed
  // path that fails later (unmounted drive, read-only target, a PS-side throw)
  // still fails after the purge.
  //
  // Validated args: `keep_scene_channels` must be read from validateArgs' OUTPUT,
  // not from rawArgs. The validator deliberately coerces stringified booleans
  // (LLM clients send `"true"`), so a raw-bag `!== true` check let
  // keep_scene_channels:"true" validate cleanly and then purge anyway — silently
  // destroying the very channels the caller asked to keep, and reporting
  // scene_channels_purged as though it were intended.
  let args: Record<string, unknown>;
  let outputPath: string;
  try {
    args = validateArgs(savePsdSchema, rawArgs);
    outputPath = checkOutputPath('output_path', args.output_path, {
      extensions: ['.psd'],
      overwrite: args.overwrite === true,
    });
  } catch (error) {
    return toolErrorResult('Error saving PSD', error);
  }

  // Drop the derived scene:* masks BEFORE writing unless asked to keep them.
  // They are full-resolution alpha channels (~51MB each on a 51MP document) that
  // the next ps_read_scene rebuilds, so baking them into the .psd is pure bloat.
  // Best-effort: a purge failure must never block the save the user asked for.
  let purged = 0;
  if (args.keep_scene_channels !== true) {
    try {
      purged = await purgeSceneChannels(connection);
    } catch (err) {
      logger.debug(
        `save_psd: scene-channel purge failed, saving anyway — ` +
          `${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // Passed explicitly (still scaled by EDITMAMEI_SCRIPT_TIMEOUT_MS), so time the
  // purge spent never comes out of the save's budget.
  const startedAt = Date.now();
  let res: ToolResult;
  try {
    const script = await snippetClient.build('savePsdAsCopy', {
      outputPath,
      maximizeCompat: args.maximize_compatibility as boolean,
    });
    const result = await runScript(connection, script, getToolTimeoutMs('ps_save_psd'));
    res = {
      content: [{ type: 'text' as const, text: `PSD saved:\n${JSON.stringify(result, null, 2)}` }],
      structuredContent: result as Record<string, unknown>,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isScriptTimeoutMessage(message)) {
      const saved = await reprobeSavedPsd(connection, outputPath, startedAt);
      res =
        saved !== 'restarted' && saved !== null
          ? saved
          : toolErrorResult(
              'Error saving PSD',
              new Error(
                saved === 'restarted'
                  ? `the save timed out after ${getToolTimeoutMs('ps_save_psd')}ms, and Photoshop has been ` +
                      `started again since. ${outputPath} may be missing or incomplete. Check which ` +
                      'documents are open, and save to a new name.'
                  : `${message} Photoshop may still be writing the file: check whether ${outputPath} ` +
                      'was just modified before saving again.'
              )
            );
    } else {
      res = toolErrorResult('Error saving PSD', error);
    }
  }
  if (!res.isError) recordOutputPath(outputPath);

  // Report the purge rather than doing it silently — the channels are gone from
  // the OPEN document too, so the next select_by_reference re-derives.
  // The snippet's raw return goes through as structuredContent,
  // which is a STRING whenever the script returned a non-JSON value; assigning a
  // property to a string primitive throws in strict mode, so only annotate a
  // real object.
  if (!res.isError && typeof res.structuredContent === 'object' && res.structuredContent !== null) {
    res.structuredContent.scene_channels_purged = purged;
  }
  return res;
}

async function exportJpegPipeline(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(exportJpegSchema, rawArgs);
    const outputPath = checkOutputPath('output_path', args.output_path, {
      extensions: ['.jpg'],
      overwrite: args.overwrite === true,
    });
    // Public scale is 0-100 (the JPEG dialog humans + the LLM know); Photoshop's
    // JPEGSaveOptions scripting scale is 0-12. Normalize here so the Go core
    // snippet keeps its 0-12 contract unchanged. 90→11, 100→12, 50→6, 0→0.
    const qualityPct = args.quality as number;
    const quality = Math.round((qualityPct / 100) * 12);
    const longEdgePx = args.long_edge_px as number | undefined;
    const embedProfile = args.embed_color_profile as boolean;
    const convertSrgb = args.convert_to_srgb as boolean;

    const params: Record<string, unknown> = { outputPath, quality, embedProfile, convertSrgb };
    if (longEdgePx !== undefined) params.longEdgePx = longEdgePx;
    if (args.ppi !== undefined) params.ppi = args.ppi;
    const script = await snippetClient.build('exportJpegPipeline', params);
    const result = (await runScript(connection, script)) as Record<string, unknown>;

    // Echo the 0-100 value the caller passed (consistent with the input scale);
    // expose the 0-12 value actually sent to Photoshop as quality_ps_scale so
    // both scales are legible and the caller never sees a silent 90→11 swap.
    const structured = {
      ...result,
      ...printSize(result, args.ppi as number | undefined),
      quality: qualityPct,
      quality_ps_scale: quality,
    };
    recordOutputPath(outputPath);

    return {
      content: [
        {
          type: 'text' as const,
          text: `JPEG exported:\n${JSON.stringify(structured, null, 2)}`,
        },
      ],
      structuredContent: structured,
    };
  } catch (error) {
    return toolErrorResult('Error exporting JPEG', error);
  }
}

async function exportPngPipeline(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  let outputPath: string | undefined;
  let ppi: number | undefined;
  const res = await runSnippetTool({
    connection,
    snippetClient,
    rawArgs,
    schema: exportPngSchema,
    snippet: 'exportPngPipeline',
    errorPrefix: 'Error exporting PNG',
    params: (args) => {
      const longEdgePx = args.long_edge_px as number | undefined;
      outputPath = checkOutputPath('output_path', args.output_path, {
        extensions: ['.png'],
        overwrite: args.overwrite === true,
      });
      const params: Record<string, unknown> = {
        outputPath,
        transparentBg: args.transparent_background as boolean,
        compression: args.compression as number,
      };
      if (longEdgePx !== undefined) params.longEdgePx = longEdgePx;
      if (args.ppi !== undefined) params.ppi = args.ppi;
      ppi = args.ppi as number | undefined;
      return params;
    },
    successText: (result) => `PNG exported:\n${JSON.stringify(result, null, 2)}`,
  });
  if (!res.isError && outputPath !== undefined) recordOutputPath(outputPath);
  if (!res.isError && typeof res.structuredContent === 'object' && res.structuredContent !== null) {
    Object.assign(res.structuredContent, printSize(res.structuredContent, ppi));
  }
  return res;
}

async function exportPdfPipeline(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(exportPdfSchema, rawArgs);
    const outputPath = checkOutputPath('output_path', args.output_path, {
      extensions: ['.pdf'],
      overwrite: args.overwrite === true,
    });
    const qualityPct = args.quality as number;
    const jpegQuality = Math.round((qualityPct / 100) * 12);
    const params: Record<string, unknown> = { outputPath, jpegQuality };
    if (args.long_edge_px !== undefined) params.longEdgePx = args.long_edge_px;
    if (args.ppi !== undefined) params.ppi = args.ppi;
    const script = await snippetClient.build('exportPdfPipeline', params);
    const result = (await runScript(connection, script)) as Record<string, unknown>;
    const structured = { ...result, quality: qualityPct, quality_ps_scale: jpegQuality };
    recordOutputPath(outputPath);
    return {
      content: [
        { type: 'text' as const, text: `PDF exported:\n${JSON.stringify(structured, null, 2)}` },
      ],
      structuredContent: structured,
    };
  } catch (error) {
    return toolErrorResult('Error exporting PDF', error);
  }
}

/** The ppi asked for and the print size it gives, from the exported pixel size. Empty without a ppi. */
function printSize(
  result: Record<string, unknown>,
  ppi: number | undefined
): Record<string, number> {
  const w = result.width_px;
  const h = result.height_px;
  if (ppi === undefined || typeof w !== 'number' || typeof h !== 'number') return {};
  return {
    ppi,
    print_width_in: Math.round((w / ppi) * 100) / 100,
    print_height_in: Math.round((h / ppi) * 100) / 100,
  };
}

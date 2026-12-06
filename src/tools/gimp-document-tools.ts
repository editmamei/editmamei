import { randomBytes } from 'node:crypto';
import { existsSync, renameSync, rmSync, statfsSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import type { GimpBackend } from '../backends/gimp/backend.js';
import { validateArgs, type JsonSchemaObject } from '../utils/validate.js';
import {
  toolGimpErrorResult,
  requireAbsoluteGimpPath,
  refuseExistingGimpFile,
  refuseMissingGimpFolder,
} from '../utils/tool-helpers.js';
import { GimpError } from '../backends/gimp/errors.js';
import {
  GIMP_COLOR_PROFILE_SCHEMA,
  GIMP_IMAGE_PROP,
  colorProfileText,
  exportedProfileText,
  runGimpTool,
  type GimpColorProfile,
} from './gimp-shared.js';

/**
 * gimp_open_document / gimp_close_document / gimp_save_xcf / gimp_export.
 *
 * Every path here is validated in the TOOL layer (the bridge trusts what
 * it's given, `bridge/ops.py`'s file header): `file_path` must be absolute,
 * writes refuse to overwrite unless `overwrite: true`, `gimp_export` refuses
 * `.xcf` (that's `gimp_save_xcf`'s job) and `gimp_save_xcf` requires it.
 *
 * `gimp_save_xcf` and `gimp_export` both dispatch the SAME bridge op
 * (`export` — `ops.py`'s `op_export` branches on the path's own extension);
 * the two tools differ only in which extension each validates for and which
 * format-specific options each accepts.
 */

interface OpenResult {
  image: number;
  width: number;
  height: number;
  base_type: string;
  precision: string;
  color_profile?: GimpColorProfile;
  layers: string[];
  orientation_applied?: number;
}

const openSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    file_path: {
      type: 'string',
      description:
        'Absolute path to an image file. Opens any format this GIMP install can load — JPEG, PNG, ' +
        'TIFF, WebP, HEIC/HEIF, XCF, and more, depending on what GIMP + its plug-ins support. Raw ' +
        'camera files (DNG, CR2, CR3, NEF, ARW, ...) need a RAW loader plug-in (darktable, ' +
        'RawTherapee, or ART) installed in GIMP; without one they are refused with a hint to ' +
        'develop them externally first, then open the resulting JPEG/TIFF here.',
    },
    precision: {
      type: 'string',
      enum: ['keep', '16', '32'],
      default: 'keep',
      description:
        "Promote bit depth on open. 'keep' leaves the file's own precision; '16' or '32' converts " +
        'to that bit depth BEFORE any grading — do this ahead of an aggressive exposure/levels/' +
        'curves move on an 8-bit source to avoid visible banding in smooth gradients.',
    },
  },
  required: ['file_path'],
};

async function gimpOpenDocument(
  gimp: GimpBackend,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(openSchema, rawArgs);
    const filePath = requireAbsoluteGimpPath('file_path', args.file_path);
    const result = await gimp.call<OpenResult>('open', {
      path: filePath,
      precision: args.precision,
    });
    return {
      content: [
        {
          type: 'text' as const,
          text:
            `Opened ${basename(filePath)} as image ${result.image} ` +
            `(${result.width}x${result.height}, ${result.base_type}, ${result.precision}` +
            (result.color_profile ? `, ${colorProfileText(result.color_profile)}` : '') +
            '). ' +
            `${result.layers.length} layer(s): ${result.layers.join(', ') || '(none)'}.` +
            (result.orientation_applied !== undefined
              ? ` Rotated upright for EXIF orientation ${result.orientation_applied}.`
              : ''),
        },
      ],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  } catch (error) {
    return toolGimpErrorResult('Error opening GIMP document', error);
  }
}

const closeSchema: JsonSchemaObject = {
  type: 'object',
  properties: { image: GIMP_IMAGE_PROP },
  required: ['image'],
};

const saveXcfSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    image: GIMP_IMAGE_PROP,
    file_path: {
      type: 'string',
      description:
        'Absolute path ending in .xcf. Saves the LIVE GIMP document — every filter stays in ' +
        "place and re-editable afterward (matches ps_save_psd's framing for .psd). For a " +
        'deliverable (flattened, or a layered .psd), use gimp_export instead.',
    },
    overwrite: {
      type: 'boolean',
      default: false,
      description: 'Refuses to overwrite an existing file unless true.',
    },
  },
  required: ['image', 'file_path'],
};

async function gimpSaveXcf(
  gimp: GimpBackend,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(saveXcfSchema, rawArgs);
    const filePath = requireAbsoluteGimpPath('file_path', args.file_path);
    if (extname(filePath).toLowerCase() !== '.xcf') {
      throw new GimpError(
        'invalid_argument',
        `"file_path" must end in .xcf, got "${filePath}" — use gimp_export for a deliverable.`
      );
    }
    refuseMissingGimpFolder(filePath, existsSync);
    refuseExistingGimpFile(filePath, args.overwrite as boolean | undefined, existsSync);
    const result = await gimp.call<{ path: string; bytes: number }>('export', {
      image: args.image,
      path: filePath,
    });
    return {
      content: [
        {
          type: 'text' as const,
          text: `Saved ${result.bytes.toLocaleString()} bytes to ${result.path} — filters stay live and re-editable.`,
        },
      ],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  } catch (error) {
    return toolGimpErrorResult('Error saving GIMP document', error);
  }
}

const FLAT_EXPORT_FORMAT_EXTENSIONS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.tif',
  '.tiff',
  '.pdf',
] as const;
const LAYERED_EXPORT_FORMAT_EXTENSIONS = ['.psd'] as const;
const EXPORT_FORMAT_EXTENSIONS = [
  ...FLAT_EXPORT_FORMAT_EXTENSIONS,
  ...LAYERED_EXPORT_FORMAT_EXTENSIONS,
] as const;

const exportSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    image: GIMP_IMAGE_PROP,
    file_path: {
      type: 'string',
      description:
        'Absolute path. The extension picks the format: jpg/jpeg, png, webp, tif/tiff, pdf (flattened), ' +
        "or psd (layered). Refuses .xcf outright — that is gimp_save_xcf's job. Metadata " +
        '(EXIF/XMP/IPTC/GPS, thumbnail) is ALWAYS stripped on export, unconditionally — never ' +
        'carried over from the source.',
    },
    overwrite: {
      type: 'boolean',
      default: false,
      description: 'Refuses to overwrite an existing file unless true.',
    },
    quality: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      default: 90,
      description:
        'JPEG/WebP quality, 1-100 (higher = better/larger). Ignored for png/tiff. WebP itself ' +
        "accepts 0 too, but JPEG's own bound is 1-100, so this schema uses the tighter bound.",
    },
    png_compression: {
      type: 'integer',
      minimum: 0,
      maximum: 9,
      default: 3,
      description:
        "PNG only: compression level, 0 (fastest, largest) to 9 (slowest, smallest). GIMP's own " +
        'default of 9 measured far slower for negligible size gain on a typical photo, hence the ' +
        'lower default here. Ignored for other formats.',
    },
    tiff_compression: {
      type: 'string',
      enum: ['none', 'lzw', 'packbits', 'jpeg', 'adobe_deflate'],
      default: 'none',
      description:
        'TIFF only: compression scheme (lzw and adobe_deflate are lossless; jpeg is lossy). ' +
        'Ignored for other formats.',
    },
    lossless: {
      type: 'boolean',
      default: false,
      description: 'WebP only: lossless encoding. Ignored for other formats.',
    },
    bit_depth: {
      type: 'integer',
      enum: [8, 16],
      default: 8,
      description: 'PNG/TIFF/PSD only: output bit depth. JPEG/WebP are always 8-bit.',
    },
    keep_alpha: {
      type: 'boolean',
      default: false,
      description:
        'PNG/WebP only: keep transparency. The visible layers are merged onto a transparent ' +
        'canvas, so areas no layer covers (a cut-out, say) stay transparent. Default false ' +
        'flattens onto white. Refused for JPEG and TIFF.',
    },
    color_profile: {
      type: 'string',
      enum: ['keep', 'srgb', 'adobe-rgb'],
      default: 'keep',
      description:
        "'keep' writes the image in its own color space with that profile embedded, so a " +
        "phone's Display P3 photo keeps its full color. 'srgb' converts to sRGB first, the " +
        'safest choice for viewers that ignore profiles, and the file carries an sRGB profile; ' +
        "'adobe-rgb' converts to Adobe RGB (RGB images only). With 'keep', plain sRGB is " +
        "written with no profile, which viewers assume. A .pdf is always written in sRGB, or gray ('adobe-rgb' " +
        'is refused there).',
    },
    ppi: {
      type: 'number',
      minimum: 1,
      maximum: 10000,
      description:
        'Print resolution written into the file, in pixels per inch. Pixels are unchanged; this sets ' +
        'the printed size (pixels / ppi), e.g. 10800 x 7200 px at 300 ppi prints 36 x 24 in, and a ' +
        "PDF page takes its size from it. Omit to keep the image's own resolution. Refused for .webp, " +
        'which stores no resolution.',
    },
  },
  required: ['image', 'file_path'],
};

interface LayeredExportResult {
  path: string;
  bytes: number;
  layers: number;
  merged_groups: string[];
  rasterized_text: string[];
  may_blend_differently: string[];
  color_profile?: GimpColorProfile;
}

const LAYER_NAMES_SHOWN = 10;

function layerNames(names: string[]): string {
  const shown = names.slice(0, LAYER_NAMES_SHOWN).map((n) => `"${n}"`);
  const more = names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

function layeredExportText(result: LayeredExportResult): string {
  const parts = [
    `Exported ${result.bytes.toLocaleString()} bytes to ${result.path} as a layered PSD with ` +
      `${result.layers} layers. Live filters were baked into their layers' pixels.`,
  ];
  if (result.merged_groups.length > 0) {
    parts.push(
      `Groups merged into one layer each, because PSD cannot store a filter on a group: ` +
        `${layerNames(result.merged_groups)}.`
    );
  }
  if (result.rasterized_text.length > 0) {
    parts.push(
      `Text layers written as pixels, not editable text: ${layerNames(result.rasterized_text)}.`
    );
  }
  if (result.may_blend_differently.length > 0) {
    parts.push(
      'Photoshop blends partly transparent layers and blend modes in gamma space, so these ' +
        `may look slightly different there: ${layerNames(result.may_blend_differently)}.`
    );
  }
  if (result.color_profile) parts.push(exportedProfileText(result.color_profile));
  parts.push('Metadata (EXIF/XMP/IPTC/GPS, thumbnail) was stripped.');
  return parts.join(' ');
}

/**
 * Where an export is written first: a dot-prefixed name in the destination's own folder, so the
 * rename onto the real name is atomic and a half-written file never sits at the destination. The
 * extension stays last because GIMP picks the format from it.
 */
function partialExportPath(filePath: string): string {
  const ext = extname(filePath);
  const stem = basename(filePath, ext);
  return join(dirname(filePath), `.${stem}.partial-${randomBytes(4).toString('hex')}${ext}`);
}

/** Free space under which a failed or stalled export is reported as a full disk. */
const LOW_DISK_BYTES = 16 * 1024 * 1024;
const NO_SPACE_RE = /no space left|ENOSPC|disk (?:is )?full|not enough (?:disk )?space/i;

function freeBytes(folder: string): number | undefined {
  try {
    const s = statfsSync(folder);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

/**
 * What a failed export says, after its partial file is dealt with: removed now, or when the
 * request GIMP is still running ends (a caller that gave up must not find the file turn up later).
 * A full disk is named as such, from GIMP's own message or from the folder's free space.
 */
/** Removes a partial file; one that cannot be removed now (still held open) is left to the session. */
function removePartial(gimp: GimpBackend, partial: string): void {
  try {
    rmSync(partial, { force: true });
  } catch {
    gimp.discardWhenDone(partial);
  }
}

function exportFailure(
  gimp: GimpBackend,
  error: unknown,
  partial: string,
  filePath: string
): unknown {
  // A call that stopped waiting leaves its partial file to the session (the call passed it as
  // `discardIfAbandoned`, so only a request that was really sent is tagged); anything else is removed here.
  const stillRunning = error instanceof GimpError && error.code === 'gimp_still_working';
  if (!stillRunning) removePartial(gimp, partial);
  const text = error instanceof Error ? error.message : String(error);
  const free = freeBytes(dirname(filePath));
  const writeFailed =
    !(error instanceof GimpError) ||
    ['gimp_op_failed', 'gimp_still_working', 'gimp_timeout'].includes(error.code);
  if (NO_SPACE_RE.test(text) || (writeFailed && free !== undefined && free < LOW_DISK_BYTES)) {
    return new GimpError(
      'gimp_op_failed',
      `The disk is full, so "${basename(filePath)}" was not written. Free some space or export to another drive, then try again.`
    );
  }
  if (error instanceof GimpError) {
    // GIMP names the partial file; the caller asked for the real one.
    const sentence = error.message.slice(error.code.length + 2);
    return new GimpError(error.code, sentence.split(basename(partial)).join(basename(filePath)));
  }
  return error;
}

/** Puts the finished partial file at the destination, replacing what is there (the caller allowed it). */
function finishExport(gimp: GimpBackend, partial: string, filePath: string): void {
  // The bridge only answers once the file exists; a stand-in backend that wrote nothing has nothing to move.
  if (!existsSync(partial)) return;
  try {
    renameSync(partial, filePath);
  } catch {
    removePartial(gimp, partial);
    throw new GimpError(
      'gimp_op_failed',
      `could not finish writing ${basename(filePath)}: the file could not be moved into place.`
    );
  }
}

async function gimpExport(
  gimp: GimpBackend,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(exportSchema, rawArgs);
    const filePath = requireAbsoluteGimpPath('file_path', args.file_path);
    const ext = extname(filePath).toLowerCase();
    if (ext === '.xcf') {
      throw new GimpError(
        'invalid_argument',
        '"file_path" must not be a .xcf file — gimp_export writes a deliverable; use ' +
          'gimp_save_xcf to save the live, re-editable document.'
      );
    }
    if (!EXPORT_FORMAT_EXTENSIONS.includes(ext as (typeof EXPORT_FORMAT_EXTENSIONS)[number])) {
      // Refused here, before dispatch: the bridge would render a full-resolution flattened
      // duplicate of the document before reaching its own extension check.
      throw new GimpError(
        'invalid_argument',
        `"file_path" must end in ${EXPORT_FORMAT_EXTENSIONS.join(', ')}, got "${ext || '(none)'}".`
      );
    }
    const keepAlpha = args.keep_alpha === true;
    if (keepAlpha && ext !== '.png' && ext !== '.webp') {
      throw new GimpError(
        'invalid_argument',
        `"keep_alpha" only works with a .png or .webp file_path, got "${ext}".`
      );
    }
    if (ext === '.webp' && args.ppi !== undefined) {
      throw new GimpError(
        'invalid_argument',
        '"ppi": a .webp stores no print resolution; use .jpg, .png, .tif, .pdf or .psd for print.'
      );
    }
    if (ext === '.pdf' && args.color_profile === 'adobe-rgb') {
      throw new GimpError(
        'invalid_argument',
        `A .pdf is written in sRGB; "color_profile" 'adobe-rgb' needs a .jpg, .png, .tif or .psd file_path.`
      );
    }
    refuseMissingGimpFolder(filePath, existsSync);
    refuseExistingGimpFile(filePath, args.overwrite as boolean | undefined, existsSync);

    // Only the option(s) relevant to the resolved format are forwarded — the
    // bridge reads a single `compression` key whose MEANING (a 0-9 int for
    // png, a string enum for tiff) depends on the format it's exporting,
    // so the two tool-level fields (png_compression / tiff_compression)
    // are never sent together.
    const partial = partialExportPath(filePath);
    const bridgeArgs: Record<string, unknown> = {
      image: args.image,
      path: partial,
      color_profile: args.color_profile,
    };
    if (ext === '.jpg' || ext === '.jpeg') {
      bridgeArgs.quality = args.quality;
    } else if (ext === '.png') {
      bridgeArgs.compression = args.png_compression;
      bridgeArgs.bit_depth = args.bit_depth;
    } else if (ext === '.webp') {
      bridgeArgs.quality = args.quality;
      bridgeArgs.lossless = args.lossless;
    } else if (ext === '.tif' || ext === '.tiff') {
      bridgeArgs.compression = args.tiff_compression;
      bridgeArgs.bit_depth = args.bit_depth;
    } else if (ext === '.psd') {
      bridgeArgs.bit_depth = args.bit_depth;
    }
    if (keepAlpha) bridgeArgs.keep_alpha = true;
    if (args.ppi !== undefined) bridgeArgs.ppi = args.ppi;

    const format = ext.replace('.', '');
    if (ext === '.psd') {
      const result = await gimp
        .call<LayeredExportResult>('export', bridgeArgs, undefined, { discardIfAbandoned: partial })
        .then((r) => {
          finishExport(gimp, partial, filePath);
          return { ...r, path: filePath };
        })
        .catch((e: unknown) => {
          throw exportFailure(gimp, e, partial, filePath);
        });
      return {
        content: [{ type: 'text' as const, text: layeredExportText(result) }],
        structuredContent: { ...result, format },
      };
    }
    const result = await gimp
      .call<{
        path: string;
        bytes: number;
        color_profile?: GimpColorProfile;
        clipping?: { pixels: number; low: number; high: number };
        ppi?: number;
        print_width_in?: number;
        print_height_in?: number;
      }>('export', bridgeArgs, undefined, { discardIfAbandoned: partial })
      .then((r) => {
        finishExport(gimp, partial, filePath);
        return { ...r, path: filePath };
      })
      .catch((e: unknown) => {
        throw exportFailure(gimp, e, partial, filePath);
      });
    const printText =
      result.ppi !== undefined && result.print_width_in !== undefined
        ? `Prints ${result.print_width_in} x ${result.print_height_in} in at ${result.ppi} ppi. `
        : '';
    return {
      content: [
        {
          type: 'text' as const,
          text:
            `Exported ${result.bytes.toLocaleString()} bytes to ${result.path}. ` +
            printText +
            (result.color_profile ? `${exportedProfileText(result.color_profile)} ` : '') +
            'Metadata (EXIF/XMP/IPTC/GPS, thumbnail) was stripped.',
        },
      ],
      structuredContent: {
        path: result.path,
        bytes: result.bytes,
        format,
        ...(result.color_profile ? { color_profile: result.color_profile } : {}),
        ...(result.clipping ? { clipping: result.clipping } : {}),
        ...(result.ppi !== undefined
          ? {
              ppi: result.ppi,
              print_width_in: result.print_width_in,
              print_height_in: result.print_height_in,
            }
          : {}),
      },
    };
  } catch (error) {
    return toolGimpErrorResult('Error exporting GIMP document', error);
  }
}

export function createGimpDocumentTools(gimp: GimpBackend): ToolDefinition[] {
  return [
    {
      tool: {
        name: 'gimp_open_document',
        description:
          'Headless GIMP: open an image file — any format this GIMP install can load (JPEG, PNG, TIFF, WebP, ' +
          'HEIC/HEIF, XCF, and more) — in the headless GIMP session and return its image id — the ' +
          'id every other gimp_* tool keys on (there is no "active document" concept: explicit ids ' +
          'beat hidden state). Opening a .xcf restores its live, re-editable filters (the ' +
          'editmamei-filters ledger). Any selection saved in the file is cleared on open (every ' +
          'gimp_* op works on the whole canvas), so a later gimp_save_xcf does not keep it. Raw ' +
          'camera files need a raw-develop plug-in (darktable, ' +
          'RawTherapee, or ART) installed in GIMP; without one they are refused with a hint to ' +
          'develop them externally first. `precision` promotes bit depth before grading — use it ' +
          'ahead of an aggressive tone move on an 8-bit source.',
        inputSchema: openSchema,
        outputSchema: {
          type: 'object',
          properties: {
            image: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
            base_type: { type: 'string' },
            precision: { type: 'string' },
            color_profile: GIMP_COLOR_PROFILE_SCHEMA,
            layers: { type: 'array', items: { type: 'string' } },
          },
        },
        annotations: {
          title: 'Open GIMP Document',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: async (args) => gimpOpenDocument(gimp, args),
    },
    {
      tool: {
        name: 'gimp_close_document',
        description:
          'Headless GIMP: close an image WITHOUT saving. Save first with gimp_save_xcf (keeps filters live) or ' +
          'gimp_export (deliverable) if the work should be kept.',
        inputSchema: closeSchema,
        outputSchema: { type: 'object', properties: { closed: { type: 'number' } } },
        annotations: {
          title: 'Close GIMP Document',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: async (args) =>
        runGimpTool({
          gimp,
          rawArgs: args,
          schema: closeSchema,
          op: 'close',
          errorPrefix: 'Error closing GIMP document',
          successText: (result) => `Closed image ${(result as { closed: number }).closed}.`,
        }),
    },
    {
      tool: {
        name: 'gimp_save_xcf',
        description:
          'Headless GIMP: save the live GIMP document to a .xcf file — filters stay in place and ' +
          're-editable afterward (the ".xcf ≈ .psd" framing: it is the working file, not the ' +
          "deliverable). Unlike gimp_export, this does NOT strip metadata — the source file's " +
          'EXIF/XMP/IPTC (including GPS) carries into the .xcf exactly as it was on open, since ' +
          'this saves the working document itself rather than exporting a flattened copy. Refuses ' +
          'to overwrite an existing file unless overwrite: true. Save early: on a very large ' +
          'document a save can take tens of seconds. A call that runs past its time limit keeps running ' +
          'and the next call waits for it, so nothing is lost; only a GIMP that stops answering for ' +
          '15 minutes is restarted, which loses every unsaved open image and filter. For a shippable copy with metadata stripped (flattened, or a layered .psd), ' +
          'use gimp_export instead.',
        inputSchema: saveXcfSchema,
        outputSchema: {
          type: 'object',
          properties: { path: { type: 'string' }, bytes: { type: 'number' } },
        },
        annotations: {
          title: 'Save GIMP Document (.xcf)',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: async (args) => gimpSaveXcf(gimp, args),
    },
    {
      tool: {
        name: 'gimp_export',
        description:
          'Headless GIMP: write a deliverable to disk — every live filter is baked in, and ALL ' +
          'metadata (EXIF/XMP/IPTC/GPS, thumbnail) is stripped unconditionally, never carried ' +
          'over from the source. Format is picked from the file_path extension: jpg/jpeg, png, ' +
          'webp, tif/tiff and pdf (one sRGB page, for print) write a FLATTENED image; psd writes a LAYERED file for finishing in ' +
          'Photoshop or another editor. In a PSD, layers keep their masks, opacity, blend modes, ' +
          'visibility and groups; filters are baked into each layer; a group with its own filter ' +
          'is merged into one layer; text layers become pixels. Photoshop blends partly ' +
          'transparent layers and blend modes in gamma space, so those can look slightly ' +
          'different there — the result lists them. Any other extension is refused, and .xcf is ' +
          'refused outright — use gimp_save_xcf for the live, re-editable document instead. ' +
          'Refuses to overwrite an existing file unless overwrite: true (with it, the existing ' +
          'file is replaced). A flattened image is composited onto white by default; keep_alpha: ' +
          'true (png or webp only) keeps transparency, so a cut-out exports with a transparent ' +
          'background. The color profile is not metadata and is kept: a wide-gamut photo ' +
          "(an iPhone's Display P3) is written with its profile embedded unless color_profile " +
          'converts it, and the result reports the space written. ppi sets the print resolution ' +
          'without resampling (a 10800 x 7200 px poster at 300 ppi prints 36 x 24 in).',
        inputSchema: exportSchema,
        outputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            bytes: { type: 'number' },
            format: { type: ['string', 'null'] },
            layers: { type: 'number', description: 'PSD only: layers written, groups included.' },
            merged_groups: {
              type: 'array',
              items: { type: 'string' },
              description: 'PSD only: groups merged into one layer to keep their own filter.',
            },
            rasterized_text: {
              type: 'array',
              items: { type: 'string' },
              description: 'PSD only: text layers written as pixels.',
            },
            may_blend_differently: {
              type: 'array',
              items: { type: 'string' },
              description:
                'PSD only: visible layers below 100% opacity or with a non-normal blend mode.',
            },
            color_profile: GIMP_COLOR_PROFILE_SCHEMA,
            clipping: {
              type: 'object',
              description:
                'Flat formats without keep_alpha: pixels of the exported picture at pure black (luminance 0-1, `low`) and ' +
                'pure white (254-255, `high`), out of `pixels`, counted as gimp_get_histogram exact: true counts them.',
              properties: {
                pixels: { type: 'number' },
                low: { type: 'number' },
                high: { type: 'number' },
              },
            },
            ppi: {
              type: 'number',
              description: 'The print resolution written, when ppi was given.',
            },
            print_width_in: { type: 'number', description: 'Flat formats: printed width at ppi.' },
            print_height_in: {
              type: 'number',
              description: 'Flat formats: printed height at ppi.',
            },
          },
        },
        annotations: {
          title: 'Export GIMP Document',
          readOnlyHint: false,
          destructiveHint: true, // overwrite: true replaces an existing file
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      handler: async (args) => gimpExport(gimp, args),
    },
  ];
}

/** Exported for the export-options schema-bounds drift test — see tests/tools/gimp-document-tools.test.ts. */
export const EXPORT_SCHEMA_FOR_TESTS = exportSchema;
export { EXPORT_FORMAT_EXTENSIONS };

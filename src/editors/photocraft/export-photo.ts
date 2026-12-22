/** export_photo in PhotoCraft. */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { pathPlatform, windowsNameProblem } from '../../utils/local-path.js';
import { fileFacts, type FileFacts } from './file-facts.js';
import { readActive } from './inspect.js';
import { flatten, layerState, type RawLayer } from './layers.js';
import { inThrowaway } from './look.js';
import { image, layers as layerSteps } from './steps.js';

export interface Exported {
  name: string;
  path: string;
  warnings: string[];
  /** What the written file says of itself, where its format tells. */
  facts: FileFacts;
}

export interface ExportOptions {
  overwrite?: boolean;
  /** Keep transparent areas (.png, .webp); else they go onto white. */
  transparent?: boolean;
  /** Bits per channel (.png, .tif, .psd). Default the document's. */
  bitDepth?: 8 | 16;
  /** .webp without loss. */
  lossless?: boolean;
}

/** Whether nothing can show through: the bottom layer is a plain, visible Background. */
function opaque(top: Awaited<ReturnType<typeof layerState>>['top']): boolean {
  const bottom = top[top.length - 1];
  return (
    bottom !== undefined &&
    bottom.name === 'Background' &&
    bottom.kind === 'Pixel' &&
    bottom.visible &&
    !bottom.hasMask
  );
}

/**
 * Save a document. The extension picks the format: .psd/.psb/.pcraft keep layers (and the open
 * document becomes that file); any other format is a flattened copy. What the file needs and the
 * document isn't (white behind it, another bit depth) is done on a duplicate, closed afterwards,
 * so the open document is as it was. The path must be inside the
 * engine's PhotoCraft write root; a relative path is taken inside it.
 */
export async function exportPhoto(
  pc: PhotoCraftBackend,
  index: number,
  path: string,
  quality?: number,
  opts: ExportOptions = {}
): Promise<Exported> {
  // Connected first: the folder PhotoCraft grants is known only then (see writeRoot).
  await pc.connect();
  if (!pc.insideWriteRoot(path)) {
    throw new PhotoCraftError(
      `path must be inside the PhotoCraft output folder (${pc.writeRoot || 'none granted'}).`,
      'bad_input'
    );
  }
  const full = isAbsolute(path) ? path : pc.writePath(path);
  // A bare name gets the file-name rule every other path gets (no stream or device names).
  const nameProblem = windowsNameProblem(full, pathPlatform());
  if (nameProblem)
    throw new PhotoCraftError(`file_path ${nameProblem}, got "${path}".`, 'bad_input');
  // PhotoCraft replaces a file without asking: check here, as the other editors do.
  if (!opts.overwrite && existsSync(full)) {
    throw new PhotoCraftError(
      `${full} exists. Pass overwrite true to replace it, or pick another name.`,
      'bad_input'
    );
  }
  mkdirSync(dirname(full), { recursive: true });
  const doc = await pc.editing(index);
  const layered = /\.(psd|psb|pcraft)$/i.test(full);
  const lossless = opts.lossless === true;
  const lossy = /\.(jpe?g|webp)$/i.test(full) && !lossless;
  const canBeClear = /\.(png|webp)$/i.test(full);
  const onWhite = canBeClear && opts.transparent !== true;
  const warnings: string[] = [];

  /** Write the active document to the file. */
  const write = async (tool: 'doc_save' | 'doc_export') => {
    const params = {
      path: full,
      ...(/\.tiff?$/i.test(full) ? { tiffTransparency: false } : {}),
    };
    const { outcome, qualityApplied } = await pc.exportCall<{
      path?: string;
      warnings?: string[];
    }>(tool, params, lossy ? (quality ?? 92) : undefined);
    return { data: outcome.data, qualityApplied };
  };
  /** Write it from a duplicate, made what the file needs. */
  const writeCopy = (o: { flat: boolean; depth?: 8 | 16 }) =>
    inThrowaway(
      pc,
      index,
      () => pc.command('image.duplicate', { name: 'Editmamei export', mergedOnly: !layered }),
      async () => {
        const count = async () =>
          flatten((await readActive(pc)).layers as RawLayer[] | undefined).length;
        const before = layered ? await count() : 0;
        if (o.depth !== undefined) {
          const s = image.depth(o.depth);
          await pc.command(s.id, s.params);
        }
        if (o.flat) {
          const s = layerSteps.flatten();
          await pc.command(s.id, s.params);
        }
        if (layered && (await count()) < before) {
          warnings.push(`PhotoCraft merged layers to write ${o.depth} bits per channel.`);
        }
        return write('doc_export');
      }
    );

  const depth =
    opts.bitDepth !== undefined && opts.bitDepth !== Number((await readActive(pc)).depth)
      ? opts.bitDepth
      : undefined;
  const flat = onWhite && !opaque((await layerState(pc)).top);
  let r =
    flat || depth !== undefined
      ? await writeCopy({ flat, depth })
      : await write(layered ? 'doc_save' : 'doc_export');
  let facts = fileFacts(full);
  // A layer called Background can still have clear areas: the file is what counts.
  if (onWhite && !flat && facts.alpha) {
    r = await writeCopy({ flat: true, depth });
    facts = fileFacts(full);
  }
  const qualityApplied = r.qualityApplied;
  warnings.push(...(r.data?.warnings ?? []));
  if (onWhite && facts.alpha) warnings.push('The file still has transparent areas.');
  if (opts.bitDepth !== undefined && facts.depth !== undefined && facts.depth !== opts.bitDepth) {
    warnings.push(`PhotoCraft wrote ${facts.depth} bits per channel, not ${opts.bitDepth}.`);
  }
  if (lossless && facts.lossless === false) {
    warnings.push(
      'PhotoCraft wrote this .webp with loss: its window uses its own export settings.'
    );
  }
  if (lossless && quality !== undefined)
    warnings.push('quality was not used: the file is lossless.');
  if (lossy && quality !== undefined && !qualityApplied) {
    warnings.push(
      `PhotoCraft exported with its own quality setting, not ${quality}: the PhotoCraft window uses its export settings.`
    );
  }
  return { name: doc.name, path: r.data?.path ?? full, warnings, facts };
}

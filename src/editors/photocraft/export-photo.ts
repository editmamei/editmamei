/** export_photo in PhotoCraft. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
  /** The picture's size in the file. */
  width: number;
  height: number;
  warnings: string[];
  /** What the written file says of itself, where its format tells. */
  facts: FileFacts;
}

export interface ExportOptions {
  overwrite?: boolean;
  /** Keep transparent areas (.png, .webp); else they go onto white, in .tif too. */
  transparent?: boolean;
  /** Bits per channel (.png, .tif, .psd). Default the document's. */
  bitDepth?: 8 | 16;
  /** .webp without loss. */
  lossless?: boolean;
  /** Scale the file's picture down so its long side is at most this. */
  longEdge?: number;
  /** Print resolution: pixels per inch. */
  ppi?: number;
  /** Convert the colors to sRGB. */
  srgb?: boolean;
  /** .tif: how it is packed. Nothing is lost. */
  tiffCompression?: 'none' | 'lzw' | 'zip';
}

function requireInside(pc: PhotoCraftBackend, path: string): void {
  if (pc.insideWriteRoot(path)) return;
  throw new PhotoCraftError(
    `path must be inside the PhotoCraft output folder (${pc.writeRoot || 'none granted'}).`,
    'bad_input'
  );
}

function requireFree(full: string, overwrite?: boolean): void {
  if (overwrite || !existsSync(full)) return;
  throw new PhotoCraftError(
    `${full} exists. Pass overwrite true to replace it, or pick another name.`,
    'bad_input'
  );
}

/**
 * On Windows a file just written can be held for a moment (antivirus, the search indexer), and
 * moving it fails until it is let go: about a second in all.
 */
const MOVE_TRIES = 10;
const MOVE_WAIT_MS = 100;

/** Move a finished file into place, replacing what is there. */
async function moveIntoPlace(part: string, full: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return renameSync(part, full);
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'unknown error';
      if (code === 'ENOENT') {
        throw new PhotoCraftError(`PhotoCraft wrote no file for ${full}.`, 'command_failed');
      }
      const held = ['EBUSY', 'EPERM', 'EACCES'].includes(code);
      if (!held || process.platform !== 'win32' || i === MOVE_TRIES) {
        throw new PhotoCraftError(
          `Could not write ${full} (${code})${held ? ': it may be open in another program' : ''}.`,
          'command_failed'
        );
      }
      await sleep(MOVE_WAIT_MS);
    }
  }
}

/** How many layers the active document has, those inside groups included. */
async function layerCount(pc: PhotoCraftBackend): Promise<number> {
  return flatten((await readActive(pc)).layers as RawLayer[] | undefined).length;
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
 * document isn't (white behind it, another size, profile or bit depth) is done on a duplicate,
 * closed afterwards,
 * so the open document is as it was. The path must be inside the engine's PhotoCraft write root; a
 * relative path is taken inside it.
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
  requireInside(pc, path);
  const full = isAbsolute(path) ? path : pc.writePath(path);
  // A bare name gets the file-name rule every other path gets (no stream or device names).
  const nameProblem = windowsNameProblem(full, pathPlatform());
  if (nameProblem)
    throw new PhotoCraftError(`file_path ${nameProblem}, got "${path}".`, 'bad_input');
  // PhotoCraft replaces a file without asking: check here, as the other editors do.
  requireFree(full, opts.overwrite);
  mkdirSync(dirname(full), { recursive: true });
  const doc = await pc.editing(index);
  const layered = /\.(psd|psb|pcraft)$/i.test(full);
  const lossless = opts.lossless === true;
  const lossy = /\.(jpe?g|webp)$/i.test(full) && !lossless;
  // PhotoCraft puts a JPEG onto white itself; these formats would keep clear areas.
  const onWhite = /\.(png|webp|tiff?)$/i.test(full) && opts.transparent !== true;
  const here = (await readActive(pc)) as {
    depth?: unknown;
    mode?: unknown;
    resolution?: unknown;
    width?: unknown;
    height?: unknown;
  };
  let size = { width: Number(here.width), height: Number(here.height) };
  const smaller =
    opts.longEdge !== undefined && opts.longEdge < Math.max(size.width, size.height)
      ? opts.longEdge
      : undefined;
  const ppi = opts.ppi !== undefined && opts.ppi !== Number(here.resolution) ? opts.ppi : undefined;
  const depth =
    opts.bitDepth !== undefined && opts.bitDepth !== Number(here.depth) ? opts.bitDepth : undefined;
  const warnings: string[] = [];

  const other =
    depth !== undefined || smaller !== undefined || ppi !== undefined || opts.srgb === true;
  const save = (tool: 'doc_save' | 'doc_export', to: string) =>
    pc.exportCall<{ path?: string; warnings?: string[] }>(
      tool,
      {
        path: to,
        ...(opts.tiffCompression ? { tiffCompression: opts.tiffCompression } : {}),
      },
      lossy ? (quality ?? 92) : undefined
    );
  /** Write a duplicate, made what the file needs. */
  const saveCopy = (to: string, flat: boolean) => {
    const steps = [
      // A palette has no room for white or for 16 bits.
      ...(/^indexed/i.test(String(here.mode)) ? [image.mode('rgb')] : []),
      ...(depth !== undefined ? [image.depth(depth)] : []),
      ...(flat ? [layerSteps.flatten()] : []),
      ...(opts.srgb ? [image.toSrgb()] : []),
      ...(smaller !== undefined ? [image.fit(smaller, smaller)] : []),
      ...(ppi !== undefined ? [image.ppi(ppi)] : []),
    ];
    pc.requireCommands(['image.duplicate', ...steps.map((s) => s.id)]);
    return inThrowaway(
      pc,
      index,
      () => pc.command('image.duplicate', { name: 'Editmamei export', mergedOnly: !layered }),
      async () => {
        const before = layered ? await layerCount(pc) : 0;
        for (const s of steps) await pc.command(s.id, s.params);
        if (layered && (await layerCount(pc)) < before) {
          warnings.push('PhotoCraft merged layers to write the file as asked.');
        }
        const made = await readActive(pc);
        size = { width: Number(made.width), height: Number(made.height) };
        return save('doc_export', to);
      }
    );
  };

  let facts: FileFacts;
  let written: Awaited<ReturnType<typeof save>>;
  if (layered && !other) {
    // The open document becomes this file, so it is saved under its own name.
    written = await save('doc_save', full);
    facts = fileFacts(full);
    warnings.push(...(written.outcome.data?.warnings ?? []));
  } else {
    // Written to a working file and moved into place once it is right: a failed or late export
    // never touches the file it was to replace.
    const part = pc.writePath('.editmamei', `export-${randomUUID()}${extname(full)}`);
    mkdirSync(dirname(part), { recursive: true });
    try {
      const flat = onWhite && !opaque((await layerState(pc)).top);
      written = flat || other ? await saveCopy(part, flat) : await save('doc_export', part);
      facts = fileFacts(part);
      // A layer called Background can still have clear areas: the file is what counts.
      if (onWhite && !flat && facts.alpha) {
        written = await saveCopy(part, true);
        facts = fileFacts(part);
      }
      // Again, now: a link or a file could have come up while PhotoCraft worked.
      requireInside(pc, full);
      requireFree(full, opts.overwrite);
      await moveIntoPlace(part, full);
    } catch (e) {
      // The caller knows the file by its own name.
      if (e instanceof Error) e.message = e.message.replaceAll(basename(part), basename(full));
      throw e;
    } finally {
      try {
        rmSync(part, { force: true });
      } catch {
        // Still held: the error or the result is what matters.
      }
    }
    warnings.push(
      ...(written.outcome.data?.warnings ?? []).map((w) =>
        w.replaceAll(basename(part), basename(full))
      )
    );
  }
  const qualityApplied = written.qualityApplied;
  if (onWhite && facts.alpha !== false) {
    warnings.push(
      facts.alpha
        ? 'The file still has transparent areas.'
        : 'Whether the file has transparent areas could not be checked.'
    );
  }
  if (opts.bitDepth !== undefined && facts.depth !== opts.bitDepth) {
    warnings.push(
      facts.depth === undefined
        ? `Whether the file has ${opts.bitDepth} bits per channel could not be checked.`
        : `PhotoCraft wrote ${facts.depth} bits per channel, not ${opts.bitDepth}.`
    );
  }
  if (lossless && !facts.lossless) {
    warnings.push(
      'PhotoCraft did not write this .webp without loss: its window uses its own export settings.'
    );
  } else if (lossless && quality !== undefined) {
    warnings.push('quality was not used: the file is lossless.');
  }
  if (lossy && quality !== undefined && !qualityApplied) {
    warnings.push(
      `PhotoCraft exported with its own quality setting, not ${quality}: the PhotoCraft window uses its export settings.`
    );
  }
  return { name: doc.name, path: full, ...size, warnings, facts };
}

/**
 * What every PhotoCraft binding shares: it runs PhotoCraft directly through the typed functions in
 * src/editors/photocraft (no tool in between), as one verb call, and returns the verb's result.
 */
import type { ToolResult } from '../../core/tool-registry.js';
import { resolve } from 'node:path';
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { asOneCall, asVerbError, photoCraft } from '../../editors/photocraft/connection.js';
import { openDeveloped } from '../../editors/photocraft/develop.js';
import { BLEND_NAMES } from '../../editors/photocraft/steps.js';
import { requireLocalPath } from '../../utils/local-path.js';
import { developAndOpen } from '../raw-develop.js';
import { VerbError, type BindContext, type Binding } from '../types.js';

export const E = 'photocraft' as const;

export type Args = Record<string, unknown>;

/**
 * A binding that runs PhotoCraft directly, as one verb call (undo takes it back in one step); its
 * failures come back as the verb layer's refusals. The body checks the call's fields first and
 * reaches for the connection (`photoCraft()`) only to run it, so a call PhotoCraft can't honour is
 * refused the same way connected or not.
 */
export const direct = (run: (a: Args, ctx: BindContext) => Promise<ToolResult>): Binding => ({
  async run(a, ctx) {
    try {
      return await asOneCall(() => run(a, ctx));
    } catch (e) {
      throw asVerbError(e);
    }
  },
});

/** A file-path field by the engine's local-path rule. PhotoCraft reads `%20` in a name as written. */
export const localPath = (field: string, value: unknown): string =>
  requireLocalPath(field, value, { percentAsWritten: true });

/**
 * Run `open` on a file PhotoCraft opens itself. One outside the folders it may read is refused
 * before PhotoCraft is asked, or, where only PhotoCraft knows its folders, in place of its own words.
 */
export async function openReadable<T>(
  pc: PhotoCraftBackend,
  path: string,
  after: string,
  open: () => Promise<T>
): Promise<T> {
  await pc.connect();
  const outside = () =>
    new VerbError(pc.outsideReadRoots(after), 'bad_input', { editor: E, fields: ['file_path'] });
  if (pc.knowsReadRoots && !pc.insideReadRoots(resolve(path))) throw outside();
  try {
    return await open();
  } catch (e) {
    if (e instanceof Error && /automation read root/i.test(e.message)) throw outside();
    throw e;
  }
}

/**
 * Develop the raw file at a.file_path, which PhotoCraft can't read, and open the picture. The engine
 * reads the raw itself, so it holds the line of PhotoCraft's read folders, before any file is touched.
 */
export async function developReadable(a: Args): Promise<ToolResult> {
  if (a.bit_depth === 32) {
    throw new VerbError(
      'A raw file develops at 8 or 16 bits: use bit_depth 8 or 16.',
      'unsupported_field',
      { editor: E, fields: ['bit_depth'] }
    );
  }
  const pc = photoCraft();
  await pc.connect();
  // One spelling for the check and the read: the system follows a link before a `..` after it.
  const file_path = resolve(localPath('file_path', a.file_path));
  if (!pc.insideReadRoots(file_path)) {
    throw new VerbError(pc.outsideReadRoots('Nothing was opened.'), 'bad_input', {
      editor: E,
      fields: ['file_path'],
    });
  }
  return developAndOpen({ ...a, file_path }, E, {
    openTiff: async (tiff) => {
      const d = await openDeveloped(pc, tiff);
      return result(`Opened ${d.name}.`, {
        document: `pc:${d.index}`,
        name: d.name,
        width: d.width,
        height: d.height,
      });
    },
  });
}

export function result(
  text: string,
  structured: Record<string, unknown>,
  image?: { data: string; mimeType: string }
): ToolResult {
  return {
    content: [{ type: 'text', text }, ...(image ? [{ type: 'image' as const, ...image }] : [])],
    structuredContent: structured,
  };
}

/** [x, y, width, height] in words: four bare numbers read as two corners just as well. */
export const inWords = (b: readonly number[] | null | undefined): string =>
  b ? `x ${b[0]}, y ${b[1]}, ${b[2]} x ${b[3]} px` : 'empty';

/** [x, y, width, height] with its sides named, as the other editors answer. */
export const namedBox = (b: readonly number[] | null | undefined) =>
  b ? { x: b[0], y: b[1], width: b[2], height: b[3] } : null;

export function docIndex(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError('No PhotoCraft document.', 'no_document');
  return Number(ctx.doc.id);
}

/** Refuse fields PhotoCraft has no control for, naming them and why. */
export function refuseUnsupported(a: Args, fields: string[], why: string): void {
  const given = fields.filter((k) => a[k] !== undefined);
  if (given.length) {
    throw new VerbError(`PhotoCraft ${why}: leave out ${given.join(', ')}.`, 'unsupported_field', {
      editor: E,
      fields: given,
    });
  }
}

/** PhotoCraft's name for a blend mode, for a layer or for a group. */
export function blendName(v: unknown, what: 'layer' | 'group'): string | undefined {
  if (v === undefined) return undefined;
  const name = BLEND_NAMES[String(v)];
  if (!name) {
    throw new VerbError(`PhotoCraft has no ${String(v)} blend mode.`, 'unsupported_field', {
      editor: E,
      fields: ['blend_mode'],
    });
  }
  if (v === 'pass_through' && what === 'layer') {
    throw new VerbError('pass_through is for groups; a layer can’t take it.', 'bad_input');
  }
  return name;
}

export const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

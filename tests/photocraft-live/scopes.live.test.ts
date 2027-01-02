/**
 * Two conversations in one process, each with its own headless PhotoCraft: runs both in the test
 * process (as a host serving several conversations does) through withPhotoCraft, interleaved, and
 * checks each sees only its own documents, numbering and layers.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PhotoCraftBackend,
  photoCraftConfigFromEnv,
} from '@editmamei/backends/photocraft/backend.ts';
import { findPhotoCraftCli } from '@editmamei/backends/photocraft/detect.ts';
import { withPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { encodePng, type RgbaImage } from '@editmamei/verbs/reference/image.ts';
import { CALL_TIMEOUT_MS, START_TIMEOUT_MS } from './support.ts';

type Result = { structuredContent?: Record<string, unknown>; isError?: boolean };

function flat(v: number): RgbaImage {
  const data = new Uint8ClampedArray(64 * 48 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([v, v, v, 255], i);
  return { width: 64, height: 48, data };
}

const home = mkdtempSync(join(tmpdir(), 'em-pc-live-scopes-'));
const backends: PhotoCraftBackend[] = [];

/** The settings each backend is configured from: none of this run's own EDITMAMEI_* values. */
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('EDITMAMEI_'))
);

/** Where a PhotoCraft in a home folder is looked for: the run's named live home, else the real one. */
const installHome = process.env.EDITMAMEI_PC_LIVE_HOME?.trim() || homedir();

/**
 * A conversation's own headless PhotoCraft, as a host makes one: it reads only its own folder
 * and writes only inside it, so no conversation can reach another's files.
 */
function makeBackend(name: string): PhotoCraftBackend {
  const own = join(home, name);
  const writeRoot = join(own, 'out');
  mkdirSync(writeRoot, { recursive: true });
  const config = photoCraftConfigFromEnv(
    {
      ...cleanEnv,
      EDITMAMEI_PHOTOCRAFT: 'headless',
      EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: writeRoot,
      EDITMAMEI_PHOTOCRAFT_READ_ROOTS: own,
    },
    { find: (env) => findPhotoCraftCli({ env, homedir: installHome }) }
  );
  if (!config || config.mode !== 'headless') throw new Error('No headless PhotoCraft here.');
  const b = new PhotoCraftBackend(config);
  backends.push(b);
  return b;
}

function call(
  pc: PhotoCraftBackend,
  verb: string,
  op: string,
  args: Record<string, unknown>,
  document?: string
): Promise<Result> {
  const ctx = {
    ...(document
      ? { doc: { editor: 'photocraft' as const, id: document.replace(/^pc:/, '') } }
      : {}),
    invoke: async (): Promise<never> => {
      throw new Error('no tools');
    },
    has: () => false,
  };
  return withPhotoCraft(pc, async () => {
    const r = (await photocraftAdapter.bindings[verb]![op]!.run(
      op === 'default' ? args : { op, ...args },
      ctx
    )) as Result;
    if (r.isError) throw new Error(`${verb} ${op} failed: ${JSON.stringify(r)}`);
    return r;
  });
}

const layerNames = (r: Result) =>
  ((r.structuredContent?.layers as Array<{ name: string }>) ?? []).map((l) => l.name);

let a: PhotoCraftBackend;
let b: PhotoCraftBackend;
const files: Record<string, string> = {};

beforeAll(async () => {
  a = makeBackend('a');
  b = makeBackend('b');
  for (const [name, owner, v] of [
    ['dark', 'a', 20],
    ['mark', 'a', 255],
    ['light', 'b', 230],
  ] as const) {
    files[name] = join(home, owner, `${name}.png`);
    writeFileSync(files[name], encodePng(flat(v), { alpha: false }));
  }
  writeFileSync(join(home, 'a', 'theirs.CR2'), 'not a real raw file');
  // Start both editors up front, so the timed calls below don't carry the start-up.
  await Promise.all([a.connect(), b.connect()]);
}, START_TIMEOUT_MS);

afterAll(async () => {
  await Promise.all(backends.map((x) => x.close().catch(() => undefined)));
  rmSync(home, { recursive: true, force: true });
});

describe('two conversations, one process', () => {
  it(
    'keeps documents, numbering and layers apart while both run at once',
    async () => {
      const [ra, rb] = await Promise.all([
        call(a, 'open_photo', 'default', { file_path: files.dark }),
        call(b, 'open_photo', 'default', { file_path: files.light }),
      ]);
      // Each PhotoCraft numbers its own documents from 0.
      expect(ra.structuredContent?.document).toBe('pc:0');
      expect(rb.structuredContent?.document).toBe('pc:0');
      expect(ra.structuredContent?.name).toMatch(/dark/);
      expect(rb.structuredContent?.name).toMatch(/light/);

      await Promise.all([
        call(a, 'place_image', 'file', { file_path: files.mark, name: 'Only A' }, 'pc:0'),
        call(b, 'inspect', 'layers', {}, 'pc:0'),
      ]);
      const [la, lb] = await Promise.all([
        call(a, 'inspect', 'layers', {}, 'pc:0'),
        call(b, 'inspect', 'layers', {}, 'pc:0'),
      ]);
      expect(layerNames(la)).toContain('Only A');
      expect(layerNames(lb)).not.toContain('Only A');

      // Closing in one conversation leaves the other's document open.
      await call(a, 'close_photo', 'default', {}, 'pc:0');
      const still = await call(b, 'inspect', 'document', {}, 'pc:0');
      expect(String(still.structuredContent?.name)).toMatch(/light/);
      await call(b, 'close_photo', 'default', {}, 'pc:0');
    },
    CALL_TIMEOUT_MS
  );

  it(
    "refuses a conversation that opens a file in another conversation's folder",
    async () => {
      const e = await call(b, 'open_photo', 'default', { file_path: files.dark }).then(
        () => undefined,
        (x: unknown) => x
      );
      // The read boundary refuses it, not some other failure.
      expect(e).toBeInstanceOf(Error);
      expect((e as Error).message).toMatch(/outside the folders PhotoCraft may read/);
      const docs = await withPhotoCraft(b, () => b.session());
      expect(docs.documents).toHaveLength(0);
    },
    CALL_TIMEOUT_MS
  );

  it(
    "runs no raw developer on a file in another conversation's folder",
    async () => {
      for (const name of ['theirs.CR2', 'missing.CR2']) {
        const file_path = join(home, 'a', name);
        for (const [verb, op] of [
          ['open_photo', 'default'],
          ['develop', 'open_raw'],
        ] as const) {
          await expect(call(b, verb, op, { file_path })).rejects.toThrow(
            /outside the folders PhotoCraft may read/
          );
        }
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    "refuses a mask image in another conversation's folder, and takes one in its own",
    async () => {
      await call(b, 'open_photo', 'default', { file_path: files.light });
      try {
        const theirs = { op: 'import', file_path: files.mark, name: 'Theirs' };
        await expect(call(b, 'saved_selection', 'import', theirs, 'pc:0')).rejects.toThrow(
          /outside the folders PhotoCraft may read/
        );
        const own = { op: 'import', file_path: files.light, name: 'Own' };
        await call(b, 'saved_selection', 'import', own, 'pc:0');
        const list = await call(b, 'saved_selection', 'list', {}, 'pc:0');
        expect(list.structuredContent?.saved_selections).toEqual([{ name: 'Own' }]);
      } finally {
        await call(b, 'close_photo', 'default', {}, 'pc:0');
      }
    },
    CALL_TIMEOUT_MS
  );
});

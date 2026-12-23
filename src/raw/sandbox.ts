/**
 * LibRaw's programs as WebAssembly (desktop/libraw), for raw files that come from elsewhere: a
 * fault in the decoder stays in its own memory, with no way to a file, a program or the network.
 * Each run has a worker thread of its own, so a time limit can stop it whatever it is doing.
 */
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { LibRawTools, Ran, Runner } from './libraw.js';

const MAX_TEXT = 64 * 1024;

/** The two programs in `dir`; undefined when any part is missing. */
export function sandboxedLibRaw(dir: string): LibRawTools | undefined {
  const parts = [
    'run.mjs',
    'raw-identify.mjs',
    'raw-identify.wasm',
    'dcraw_emu.mjs',
    'dcraw_emu.wasm',
  ];
  if (!parts.every((p) => existsSync(join(dir, p)))) return undefined;
  return { identify: join(dir, 'raw-identify.mjs'), decode: join(dir, 'dcraw_emu.mjs') };
}

/**
 * Runs one of them as `execRunner` runs the native ones. The input is the last argument and the
 * output the one after -Z, both plain names in `cwd`.
 */
export const sandboxRunner: Runner = (program, args, { timeoutMs, cwd }) =>
  new Promise((resolve, reject) => {
    const z = args.indexOf('-Z');
    const worker = new Worker(join(program, '..', 'run.mjs'), {
      workerData: {
        program: pathToFileURL(program).href,
        args,
        cwd,
        input: args[args.length - 1],
        output: z < 0 ? undefined : args[z + 1],
        maxText: MAX_TEXT,
      },
      env: {},
      execArgv: [],
      stdin: false,
      stdout: true,
      stderr: true,
    });
    let settled = false;
    const settle = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().then(end, end);
    };
    const timer = setTimeout(
      () => settle(() => resolve({ code: null, timedOut: true, stdout: '', stderr: '' })),
      timeoutMs
    );
    worker.once('message', (ran: { code: number | null; stdout: string; stderr: string }) =>
      settle(() => resolve({ ...ran, code: codeOf(ran), timedOut: false }))
    );
    worker.once('error', (error) => settle(() => reject(error)));
    worker.once('exit', (code) =>
      settle(() => reject(new Error(`the raw decoder ended early (${code})`)))
    );
  });

/**
 * LibRaw goes on after data it cannot make sense of and reports success, which for a compression
 * it does not know (Nikon's high efficiency NEF) is a picture of noise. Here that is a failure.
 */
function codeOf(ran: Pick<Ran, 'code' | 'stderr'>): number | null {
  return ran.code === 0 && /: (data corrupted at \d+|unexpected end of file)/.test(ran.stderr)
    ? 1
    : ran.code;
}

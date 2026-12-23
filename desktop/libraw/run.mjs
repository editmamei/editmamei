// One run of a LibRaw program, in a worker thread of its own (src/raw/sandbox.ts starts it and stops it on time).
//
// Trust boundary: the raw file may be made by anyone, and LibRaw is C++. Inside WebAssembly a fault in it reaches its
// own memory and nothing else. It is given one file, in a file system that exists in memory only, and what comes back
// is its exit status, a little text, and the one file whose name was chosen here. No other name that it makes is read:
// a name is its own to choose, and could lead out of the folder.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const { program, args, cwd, input, output, maxText } = workerData;

const text = { stdout: '', stderr: '' };
const keep = (to) => (line) => {
  if (text[to].length < maxText) text[to] += `${line.slice(0, maxText)}\n`;
};

const { default: load } = await import(program);
const lib = await load({ print: keep('stdout'), printErr: keep('stderr') });
lib.FS.mkdir('/run');
lib.FS.chdir('/run');
lib.FS.writeFile(input, readFileSync(join(cwd, input)));

let code;
try {
  code = lib.callMain(args);
} catch (error) {
  // It stopped itself: out of memory, or a fault that WebAssembly caught.
  code = null;
  keep('stderr')(String(error));
}

if (code === 0 && output !== undefined) {
  let picture;
  try {
    picture = lib.FS.readFile(output);
  } catch {
    // None was written: the caller looks for it.
  }
  if (picture) writeFileSync(join(cwd, output), picture, { flag: 'wx' });
}
parentPort.postMessage({ code, ...text });

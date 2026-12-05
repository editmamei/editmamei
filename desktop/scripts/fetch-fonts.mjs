// Fetches the fonts compose pages may use into src-tauri/resources/fonts/<lock path>, each file checked against its sum
// in fonts.lock. The app bundles them and puts them where the engine looks before it downloads (src-tauri/src/fonts.rs).
// A file already there with the right sum is kept. Fails on any file it cannot fetch or check.
//
//   node scripts/fetch-fonts.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const out = join(desktop, 'src-tauri', 'resources', 'fonts');
const MAX_FILE = 10 * 1024 * 1024;
const PATH_RE = /^(ofl|apache|ufl)\/[a-z0-9]{1,60}\/[A-Za-z0-9_-]{1,80}(?:\[[A-Za-z0-9,]{1,120}\])?\.(?:ttf|txt)$/;

const text = readFileSync(join(desktop, 'fonts.lock'), 'utf8');
const commit = /^# commit ([0-9a-f]{40})$/m.exec(text)?.[1];
if (!commit) throw new Error('fonts.lock: no "# commit <sha>" line');
const entries = [];
for (const raw of text.split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
  if (!m || !PATH_RE.test(m[2])) throw new Error(`fonts.lock: not a line it can read: ${JSON.stringify(line.slice(0, 80))}`);
  entries.push({ sha256: m[1], path: m[2] });
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const url = (path) => `https://raw.githubusercontent.com/google/fonts/${commit}/${path.replace(/\[/g, '%5B').replace(/\]/g, '%5D')}`;

async function fetchChecked(entry) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url(entry.path), { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > MAX_FILE) throw new Error(`larger than ${MAX_FILE} bytes`);
      const got = sha(body);
      if (got !== entry.sha256) throw new Error(`sha256 ${got} does not match the lock`);
      return body;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`${entry.path}: ${last?.message ?? last}`);
}

let fetched = 0;
let kept = 0;
const queue = [...entries];
async function worker() {
  for (let entry = queue.shift(); entry; entry = queue.shift()) {
    const dest = join(out, ...entry.path.split('/'));
    if (existsSync(dest) && sha(readFileSync(dest)) === entry.sha256) {
      kept++;
      continue;
    }
    const body = await fetchChecked(entry);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(`${dest}.part`, body);
    renameSync(`${dest}.part`, dest);
    fetched++;
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
console.log(`fonts: ${entries.length} files in src-tauri/resources/fonts (${fetched} fetched, ${kept} already there)`);

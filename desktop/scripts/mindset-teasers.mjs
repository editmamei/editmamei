// Writes the Free user's Mindsets preview catalog from a Pro engine: src-tauri/resources/teasers/mindsets.json.
// The catalog is Pro material, so it is gitignored and bundled into the app at build time; it is never committed.
//
//   node scripts/mindset-teasers.mjs --engine-source <built Pro engine tree> [--out <dir>]
//
// Per built-in mindset: id, name, the one-line "what it looks for", and the answers to the eye and light questions.
// Also the builder's first question (the eye), so a Free user can feel the builder. Before and after pictures, when
// present as images/<id>-before.<png|jpg|webp> and images/<id>-after.<png|jpg|webp> beside the catalog, are named in it.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from './mindset-teasers-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : d);
const source = opt('--engine-source', undefined);
if (!source) throw new Error('pass --engine-source <built Pro engine tree> (the public engine has no mindset tools)');
const out = resolve(opt('--out', join(desktop, 'src-tauri', 'resources', 'teasers')));
const entry = join(resolve(source), 'dist', 'index.js');
if (!existsSync(entry)) throw new Error(`no built engine at ${entry}; build it first`);

const child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'ignore'] });
let buf = '';
let next = 1;
const pending = new Map();
child.stdout.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    const p = pending.get(m.id);
    if (!p) continue;
    pending.delete(m.id);
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
  }
});
const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
const request = (method, params) =>
  new Promise((resolveReq, reject) => {
    const id = next++;
    const t = setTimeout(() => reject(new Error(`${method} timed out`)), 120000);
    pending.set(id, { resolve: (v) => (clearTimeout(t), resolveReq(v)), reject: (e) => (clearTimeout(t), reject(e)) });
    send({ jsonrpc: '2.0', id, method, params });
  });

try {
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mindset-teasers', version: '1.0.0' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const tools = (await request('tools/list', {})).tools.map((t) => t.name);
  const tool = tools.includes('ps_my_mindset') ? 'ps_my_mindset' : tools.includes('gimp_my_mindset') ? 'gimp_my_mindset' : null;
  if (!tool) throw new Error('this engine has no mindset tool: pass a Pro engine');
  const call = async (args) => {
    const r = await request('tools/call', { name: tool, arguments: args });
    if (r.isError) throw new Error(JSON.stringify(r.content));
    return r.structuredContent;
  };
  const images = existsSync(join(out, 'images')) ? readdirSync(join(out, 'images')) : [];
  const catalog = await buildCatalog({ questions: (await call({ op: 'questions' })).questions, answersFor: async (id) => (await call({ op: 'questions', from: id })).answers, images });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'mindsets.json'), JSON.stringify(catalog, null, 2) + '\n');
  console.log(`wrote ${catalog.mindsets.length} mindsets to ${join(out, 'mindsets.json')} (${catalog.mindsets.filter((m) => m.before && m.after).length} with a before and after)`);
} finally {
  child.stdin.end();
  setTimeout(() => child.kill(), 500);
}

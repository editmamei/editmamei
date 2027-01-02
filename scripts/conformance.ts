/**
 * Conformance kit: runs the reference cases (src/verbs/reference/cases.ts) through one live
 * editor on the verbs surface, and writes a side-by-side report of reference, editor and ΔE heat
 * map, with the numbers.
 *
 * It opens only the test charts it writes itself, names the document it opened in every call,
 * stops a case when its open fails, and closes without saving. A close that fails fails its case,
 * and the run ends with exit code 1 when a document it opened is still open, or when no case could
 * be compared at all. Telemetry is off and the engine runs with a scratch home, so no settings or
 * logs of the person running it are touched. PhotoCraft opens files only from folders it was given,
 * so the run names its own folder (and the --photos one) for it. GIMP on
 * Windows needs two things under a scratch home: its profile folder named outright
 * (GIMP3_DIRECTORY; with USERPROFILE moved, Windows can't resolve its usual one and GIMP hangs on
 * "Cannot create folder ''"), and HOME left alone (moving HOME hangs GIMP silently). The engine
 * finds its home through USERPROFILE on Windows, so it is still isolated.
 *
 * Usage:
 *   npm run build
 *   tsx scripts/conformance.ts --editor photoshop --out <folder> [--only curves_s,crop]
 *     [--photos <folder of PNG/JPEG photos>] [--baseline <an earlier report.json>]
 *     [--verbose (engine debug log in engine.log)]
 *
 * --photos runs every photo-friendly case on each photo as well (named case@photo). Give it small
 * copies (about 1024 px on the long edge): the reference decodes them in plain JavaScript.
 *
 * Reading it: "exact" cases (curves, levels, invert, geometry) must match by the numbers. For
 * "calibrated" cases the editors share an intent but not a formula, so the side-by-side is judged
 * by eye; there the numbers are for drift. Give --baseline to flag any case whose p95 moved by
 * more than 1 since that run.
 */
import { createWriteStream, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, delimiter, extname, join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { CASES, CHARTS, PHOTO_CASES, type ConformanceCase } from '../src/verbs/reference/cases.js';
import { decodeImage, encodePng } from '../src/verbs/reference/image.js';
import { compare, deltaMap, heatMap, type Difference } from '../src/verbs/reference/metrics.js';
import {
  closeCase,
  leftOpen,
  nothingCompared,
  textOf,
  type CallResult,
} from './lib/conformance-close.js';

interface Options {
  editor: string;
  out: string;
  only?: string[];
  dist: string;
  baseline?: string;
  photos?: string;
  verbose?: boolean;
}

function parse(argv: string[]): Options {
  const o: Partial<Options> = { dist: resolve('dist/index.js') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--editor') o.editor = v;
    else if (a === '--out') o.out = resolve(v);
    else if (a === '--only') o.only = v.split(',');
    else if (a === '--dist') o.dist = resolve(v);
    else if (a === '--baseline') o.baseline = resolve(v);
    else if (a === '--photos') o.photos = resolve(v);
    else if (a === '--verbose') {
      o.verbose = true;
      continue;
    } else throw new Error(`unknown option ${a}`);
    i++;
  }
  if (!o.editor || !['photoshop', 'gimp', 'photocraft'].includes(o.editor) || !o.out) {
    throw new Error(
      'usage: tsx scripts/conformance.ts --editor photoshop|gimp|photocraft --out <folder>'
    );
  }
  return o as Options;
}

type Verdict = 'match' | 'close' | 'differs' | 'size' | 'failed';

interface Row {
  name: string;
  expect: string;
  verdict: Verdict;
  diff?: Difference;
  error?: string;
  /** p95 in the baseline run, when one was given and had this case. */
  baselineP95?: number;
  drift?: boolean;
  ms: number;
}

function verdict(d: Difference): Verdict {
  if (!d.sameSize) return 'size';
  return d.p95 <= 2 ? 'match' : d.p95 <= 5 ? 'close' : 'differs';
}

async function main(): Promise<void> {
  const o = parse(process.argv.slice(2));
  const dirs = {
    charts: join(o.out, 'charts'),
    out: join(o.out, o.editor),
    home: join(o.out, 'home'),
  };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });

  const chartFile: Record<string, string> = {};
  for (const [name, make] of Object.entries(CHARTS)) {
    chartFile[name] = join(dirs.charts, `${name}.png`);
    writeFileSync(chartFile[name], encodePng(make(), { alpha: false }));
  }

  // The whole environment (GIMP's Python bridge needs the usual Windows variables), minus every
  // EDITMAMEI_* setting of the person running it (a license key included), with a scratch home.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^EDITMAMEI_/i.test(k)) env[k] = v;
  }
  const gimpOnWindows = o.editor === 'gimp' && process.platform === 'win32';
  if (gimpOnWindows) mkdirSync(join(dirs.home, 'gimp-profile'), { recursive: true });
  Object.assign(env, {
    ...(gimpOnWindows
      ? { USERPROFILE: dirs.home, GIMP3_DIRECTORY: join(dirs.home, 'gimp-profile') }
      : { USERPROFILE: dirs.home, HOME: dirs.home }),
    EDITMAMEI_TELEMETRY_URL: 'off',
    EDITMAMEI_EDITOR: o.editor,
    ...(o.editor === 'photocraft'
      ? {
          EDITMAMEI_PHOTOCRAFT_READ_ROOTS: [o.out, ...(o.photos ? [o.photos] : [])].join(delimiter),
          EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: o.out,
        }
      : {}),
    ...(o.verbose ? { EDITMAMEI_VERBOSE_LOGGING: '1' } : {}),
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [o.dist],
    env,
    stderr: 'pipe',
  });
  const engineLog = createWriteStream(join(dirs.out, 'engine.log'));
  transport.stderr?.pipe(engineLog);
  const client = new Client({ name: 'editmamei-conformance', version: '0' });
  await client.connect(transport);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }, { timeout: 180000 }) as Promise<CallResult>;

  const before = new Map<string, Row>(
    o.baseline
      ? (JSON.parse(readFileSync(o.baseline, 'utf8')) as { rows: Row[] }).rows.map((r) => [
          r.name,
          r,
        ])
      : []
  );
  // Each job: a case on its chart, and with --photos each photo case on each photo.
  const jobs: { name: string; c: ConformanceCase; file: string }[] = CASES.map((c) => ({
    name: c.name,
    c,
    file: chartFile[c.chart],
  }));
  if (o.photos) {
    const photos = readdirSync(o.photos)
      .filter((f) => /\.(png|jpe?g)$/i.test(f))
      .sort();
    for (const p of photos) {
      for (const c of CASES.filter((x) => PHOTO_CASES.includes(x.name))) {
        jobs.push({
          name: `${c.name}@${basename(p, extname(p))}`,
          c,
          file: join(o.photos, p),
        });
      }
    }
  }

  const rows: Row[] = [];
  const openedHere = new Set<string>();
  for (const { name, c, file: sourceFile } of jobs) {
    if (o.only && !o.only.includes(name) && !o.only.includes(c.name)) continue;
    const t0 = Date.now();
    const row: Row = { name, expect: c.expect, verdict: 'failed', ms: 0 };
    rows.push(row);
    const source = decodeImage(readFileSync(sourceFile));
    writeFileSync(
      join(dirs.out, `${name}.reference.png`),
      encodePng(c.reference(source), { alpha: false })
    );

    // An editor's first launch with a fresh profile (this scratch home) can take minutes.
    let opened = await call('open_photo', { file_path: sourceFile, editor: o.editor });
    for (
      let tries = 0;
      opened.isError && /still starting/i.test(textOf(opened)) && tries < 30;
      tries++
    ) {
      if (tries === 0) console.log(`${o.editor} is still starting; waiting...`);
      await new Promise((r) => setTimeout(r, 20000));
      opened = await call('open_photo', { file_path: sourceFile, editor: o.editor });
    }
    const document = opened.structuredContent?.document;
    if (opened.isError || typeof document !== 'string') {
      row.error = `open_photo: ${textOf(opened)}`;
      row.ms = Date.now() - t0;
      console.log(`FAIL ${name}: ${row.error}`);
      continue;
    }
    openedHere.add(document);
    try {
      for (const s of c.steps) {
        const r = await call(s.verb, { ...s.args, document });
        if (r.isError) throw new Error(`${s.verb}: ${textOf(r)}`);
      }
      const file = join(dirs.out, `${name}.png`);
      const ex = await call('export_photo', { document, file_path: file, overwrite: true });
      if (ex.isError) throw new Error(`export_photo: ${textOf(ex)}`);
      const actual = decodeImage(readFileSync(file));
      const reference = c.reference(source);
      row.diff = compare(reference, actual);
      row.verdict = verdict(row.diff);
      if (row.diff.sameSize) {
        writeFileSync(
          join(dirs.out, `${name}.heat.png`),
          encodePng(heatMap(actual.width, actual.height, deltaMap(reference, actual)), {
            alpha: false,
          })
        );
      }
    } catch (e) {
      row.error = e instanceof Error ? e.message : String(e);
    } finally {
      await closeCase(call, document, row);
    }
    row.ms = Date.now() - t0;
    const was = before.get(name);
    if (was) {
      row.baselineP95 = was.diff?.p95;
      row.drift =
        was.verdict !== row.verdict ||
        (was.diff?.sameSize && row.diff?.sameSize && Math.abs(was.diff.p95 - row.diff.p95) > 1) ||
        false;
    }
    const d = row.diff;
    console.log(
      `${row.drift ? 'DRIFT ' : ''}${row.verdict.padEnd(7)} ${name.padEnd(24)} ${
        row.error ??
        (d?.sameSize
          ? `mean ${d.mean.toFixed(2)} p95 ${d.p95.toFixed(2)} max ${d.max.toFixed(1)}`
          : 'size differs')
      }`
    );
  }
  const nothing = nothingCompared(rows);
  if (nothing) {
    console.error(`FAIL run: ${nothing}`);
    process.exitCode = 1;
  }
  const left = await leftOpen(call, openedHere);
  if (left) {
    console.error(`FAIL documents: ${left}`);
    process.exitCode = 1;
  }
  await client.close();

  writeFileSync(join(dirs.out, 'report.json'), JSON.stringify({ editor: o.editor, rows }, null, 2));
  writeFileSync(join(dirs.out, 'index.html'), html(o.editor, rows));
  console.log(`report: ${join(dirs.out, 'index.html')}`);
}

function html(editor: string, rows: Row[]): string {
  const esc = (s: string) =>
    s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  const fmt = (d?: Difference) =>
    !d
      ? ''
      : d.sameSize
        ? `mean ${d.mean.toFixed(2)} · p95 ${d.p95.toFixed(2)} · max ${d.max.toFixed(1)} · ${(d.visible * 100).toFixed(1)}% above 3`
        : `size ${d.width[1]}×${d.height[1]}, reference ${d.width[0]}×${d.height[0]}`;
  const body = rows
    .map(
      (r) => `<section class="${r.verdict}">
<h2>${esc(r.name)} <span>${r.verdict}</span> <small>expected ${r.expect}${
        r.drift ? ` · DRIFT from baseline p95 ${r.baselineP95?.toFixed(2) ?? 'n/a'}` : ''
      }</small></h2>
<p>${esc(r.error ?? fmt(r.diff))}</p>
<div class="row"><figure><img src="${r.name}.reference.png"><figcaption>reference</figcaption></figure>
${r.error ? '' : `<figure><img src="${r.name}.png"><figcaption>${editor}</figcaption></figure>`}
${r.diff?.sameSize ? `<figure><img src="${r.name}.heat.png"><figcaption>ΔE00 (black = same, red ≥ 10)</figcaption></figure>` : ''}</div>
</section>`
    )
    .join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Conformance: ${editor}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;background:#111;color:#ddd}section{border-top:1px solid #333;padding:12px 0}
h2{font-size:16px;margin:0 0 4px}h2 span{font-size:12px;padding:2px 6px;border-radius:4px;background:#333}
.match h2 span{background:#1d5e2e}.close h2 span{background:#6b5a12}.differs h2 span,.size h2 span,.failed h2 span{background:#7a1f1f}
small{color:#888;font-weight:normal}.row{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0}img{max-width:360px;image-rendering:pixelated;display:block}
figcaption{color:#888;font-size:12px}</style></head><body><h1>Conformance: ${editor}</h1>
<p>${rows.filter((r) => r.verdict === 'match').length} match, ${rows.filter((r) => r.verdict === 'close').length} close, ${
    rows.filter((r) => !['match', 'close'].includes(r.verdict)).length
  } differ or failed, of ${rows.length}. Match: 95% of pixels within ΔE00 2. Close: within 5.
Exact cases must match. Calibrated cases share an intent, not a formula: judge them by eye; their numbers track drift.${
    rows.some((r) => r.drift)
      ? ` <strong>${rows.filter((r) => r.drift).length} drifted from the baseline.</strong>`
      : ''
  }</p>
${body}</body></html>`;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

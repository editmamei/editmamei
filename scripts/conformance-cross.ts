/**
 * Cross-editor sheet: two conformance runs side by side (editor A, editor B, the reference) with
 * the ΔE between the two editors. The bar for a shared op is that its result reads the same
 * whichever editor ran it; this page is for judging that by eye.
 *
 * Usage:
 *   tsx scripts/conformance-cross.ts <run A folder> <run B folder> <out folder>
 * Each run folder is one `conformance.ts --out X` editor folder (X/photoshop, X/gimp).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { decodeImage, encodePng } from '../src/verbs/reference/image.js';
import { compare, deltaMap, heatMap, type Difference } from '../src/verbs/reference/metrics.js';

interface Row {
  name: string;
  expect: string;
  verdict: string;
  error?: string;
}

function main(): void {
  const [a, b, outArg] = process.argv.slice(2).map((p) => resolve(p));
  if (!a || !b || !outArg) {
    throw new Error('usage: tsx scripts/conformance-cross.ts <run A> <run B> <out>');
  }
  mkdirSync(outArg, { recursive: true });
  const ra = JSON.parse(readFileSync(join(a, 'report.json'), 'utf8')) as {
    editor: string;
    rows: Row[];
  };
  const rb = JSON.parse(readFileSync(join(b, 'report.json'), 'utf8')) as {
    editor: string;
    rows: Row[];
  };
  const inB = new Map(rb.rows.map((r) => [r.name, r]));
  const out: { name: string; expect: string; diff?: Difference; note?: string }[] = [];
  for (const r of ra.rows) {
    const other = inB.get(r.name);
    if (!other) continue;
    const fa = join(a, `${r.name}.png`);
    const fb = join(b, `${r.name}.png`);
    const row: (typeof out)[number] = { name: r.name, expect: r.expect };
    out.push(row);
    for (const [f, tag] of [
      [fa, 'a'],
      [fb, 'b'],
      [join(a, `${r.name}.reference.png`), 'ref'],
    ] as const) {
      if (existsSync(f)) copyFileSync(f, join(outArg, `${r.name}.${tag}.png`));
    }
    if (!existsSync(fa) || !existsSync(fb)) {
      row.note = `${!existsSync(fa) ? ra.editor : rb.editor} has no result (${(!existsSync(fa) ? r : other).error ?? 'failed'})`;
      continue;
    }
    const ia = decodeImage(readFileSync(fa));
    const ib = decodeImage(readFileSync(fb));
    row.diff = compare(ia, ib);
    if (row.diff.sameSize) {
      writeFileSync(
        join(outArg, `${r.name}.heat.png`),
        encodePng(heatMap(ia.width, ia.height, deltaMap(ia, ib)), { alpha: false })
      );
    }
    const d = row.diff;
    console.log(
      `${r.name.padEnd(36)} ${d.sameSize ? `mean ${d.mean.toFixed(2)} p95 ${d.p95.toFixed(2)}` : 'size differs'}`
    );
  }
  const esc = (s: string) =>
    s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  const cls = (d?: Difference) =>
    !d || !d.sameSize ? 'differs' : d.p95 <= 2 ? 'match' : d.p95 <= 5 ? 'close' : 'differs';
  const body = out
    .map((r) => {
      const d = r.diff;
      const nums = r.note
        ? esc(r.note)
        : d?.sameSize
          ? `between the editors: mean ${d.mean.toFixed(2)} · p95 ${d.p95.toFixed(2)} · ${(d.visible * 100).toFixed(1)}% above 3`
          : 'sizes differ';
      const fig = (tag: string, cap: string) =>
        existsSync(join(outArg, `${r.name}.${tag}.png`))
          ? `<figure><img src="${r.name}.${tag}.png"><figcaption>${cap}</figcaption></figure>`
          : '';
      return `<section class="${cls(d)}"><h2>${esc(r.name)} <span>${cls(d)}</span> <small>${r.expect}</small></h2><p>${nums}</p>
<div class="row">${fig('a', ra.editor)}${fig('b', rb.editor)}${fig('ref', 'reference')}${
        existsSync(join(outArg, `${r.name}.heat.png`))
          ? `<figure><img src="${r.name}.heat.png"><figcaption>ΔE00 ${ra.editor} vs ${rb.editor}</figcaption></figure>`
          : ''
      }</div></section>`;
    })
    .join('\n');
  writeFileSync(
    join(outArg, 'index.html'),
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${ra.editor} vs ${rb.editor}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;background:#111;color:#ddd}section{border-top:1px solid #333;padding:12px 0}
h2{font-size:16px;margin:0 0 4px}h2 span{font-size:12px;padding:2px 6px;border-radius:4px;background:#333}
.match h2 span{background:#1d5e2e}.close h2 span{background:#6b5a12}.differs h2 span{background:#7a1f1f}
small{color:#888;font-weight:normal}.row{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0}img{max-width:320px;display:block}
figcaption{color:#888;font-size:12px}</style></head><body><h1>${ra.editor} vs ${rb.editor}</h1>
<p>Same call, two editors (${basename(a)} and ${basename(b)} runs). The heat map is the difference between the two editors, not against the reference. Judge by eye: a shared op should read the same in both.</p>
${body}</body></html>`
  );
  console.log(`sheet: ${join(outArg, 'index.html')}`);
}

main();

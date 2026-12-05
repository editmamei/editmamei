#!/usr/bin/env node
// Builds desktop/THIRD-PARTY-NOTICES.md: every Rust crate the app and its render helper are built from, and every
// JavaScript package compiled into its window, with each package's license and its own license files.
//
//   node desktop/scripts/third-party-notices.mjs           write the file
//   node desktop/scripts/third-party-notices.mjs --check   exit 1 when the file is out of date
//
// Needs cargo and the crates' sources (`cargo fetch --locked` downloads them) and desktop/node_modules (npm ci).
// Identical license texts are printed once, followed by the packages they cover.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = join(desktop, 'THIRD-PARTY-NOTICES.md');
const MANIFESTS = [
  join(desktop, 'src-tauri', 'Cargo.toml'),
  join(desktop, 'render-helper', 'Cargo.toml'),
];
// Packages compiled into the window: the runtime dependencies, plus Svelte, whose runtime the compiler bundles.
const JS_ROOTS_EXTRA = ['svelte'];
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense|copyright|authors)([-._].*)?$/i;

function licenseFiles(dir) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => LICENSE_FILE.test(n) && statSync(join(dir, n)).isFile())
    .sort()
    .map((n) => ({
      name: n,
      text: readFileSync(join(dir, n), 'utf8').replace(/\r\n/g, '\n').trim(),
    }));
}

function rustPackages() {
  const seen = new Map();
  for (const manifest of MANIFESTS) {
    const meta = JSON.parse(
      execFileSync(
        'cargo',
        ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest],
        {
          encoding: 'utf8',
          maxBuffer: 256 * 1024 * 1024,
        }
      )
    );
    const own = new Set(meta.workspace_members);
    for (const p of meta.packages) {
      if (own.has(p.id) || p.source === null) continue;
      const key = `${p.name}@${p.version}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        kind: 'Rust crate',
        name: p.name,
        version: p.version,
        license: p.license ?? (p.license_file ? 'see its license file' : 'not stated'),
        home: p.repository ?? p.homepage ?? `https://crates.io/crates/${p.name}`,
        files: licenseFiles(dirname(p.manifest_path)),
      });
    }
  }
  return [...seen.values()];
}

function jsPackages() {
  const lock = JSON.parse(readFileSync(join(desktop, 'package-lock.json'), 'utf8'));
  const pkgs = lock.packages;
  const rootDeps = Object.keys(pkgs['']?.dependencies ?? {});
  const want = [...rootDeps, ...JS_ROOTS_EXTRA];
  const found = new Map();
  // Resolve each dependency the way node does: nested node_modules first, then the top level.
  const resolveDep = (from, name) => {
    let base = from;
    for (;;) {
      const p = `${base ? `${base}/` : ''}node_modules/${name}`;
      if (pkgs[p]) return p;
      if (!base) return null;
      const i = base.lastIndexOf('/node_modules/');
      base = i < 0 ? '' : base.slice(0, i);
    }
  };
  const queue = want.map((n) => resolveDep('', n)).filter(Boolean);
  while (queue.length) {
    const path = queue.shift();
    if (found.has(path)) continue;
    const entry = pkgs[path];
    found.set(path, entry);
    for (const dep of Object.keys({
      ...(entry.dependencies ?? {}),
      ...(entry.optionalDependencies ?? {}),
    })) {
      const r = resolveDep(path, dep);
      if (r && !found.has(r)) queue.push(r);
    }
  }
  const out = [];
  for (const [path, entry] of found) {
    const dir = join(desktop, path);
    let pj = {};
    try {
      pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    } catch {
      // Not installed here (another platform's optional package): its lock entry still names it.
    }
    const name = pj.name ?? path.split('node_modules/').pop();
    const repo = typeof pj.repository === 'string' ? pj.repository : pj.repository?.url;
    out.push({
      kind: 'JavaScript package',
      name,
      version: entry.version ?? pj.version ?? '',
      license: entry.license ?? pj.license ?? 'not stated',
      home: (repo ?? pj.homepage ?? `https://www.npmjs.com/package/${name}`).replace(/^git\+/, ''),
      files: licenseFiles(dir),
    });
  }
  return out;
}

function render(pkgs) {
  pkgs.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version)
  );
  const lines = [
    '# Third-party notices: Editmamei Desktop',
    '',
    'Editmamei Desktop and its render helper are built from the open-source packages below. Each is used under its',
    'own license, named next to it; the license texts follow, each printed once with the packages it covers. Packages',
    'only used to build or test the app are not part of it and are not listed. Node.js and the fonts the app bundles',
    'are listed in NOTICES.md at the root of this repository.',
    '',
    'Generated by `desktop/scripts/third-party-notices.mjs` from Cargo.lock and package-lock.json. Do not edit by hand.',
    '',
    '## Packages',
    '',
    '| Package | Version | License | Kind |',
    '| --- | --- | --- | --- |',
  ];
  for (const p of pkgs)
    lines.push(
      `| [${p.name}](${p.home}) | ${p.version} | ${p.license.replace(/\|/g, '/')} | ${p.kind} |`
    );
  const texts = new Map();
  const missing = [];
  for (const p of pkgs) {
    if (p.files.length === 0) missing.push(p);
    for (const f of p.files) {
      const h = createHash('sha256').update(f.text).digest('hex');
      if (!texts.has(h)) texts.set(h, { text: f.text, who: [] });
      texts.get(h).who.push(`${p.name} ${p.version} (${f.name})`);
    }
  }
  lines.push('', '## License texts', '');
  for (const { text, who } of [...texts.values()].sort((a, b) =>
    a.who[0].localeCompare(b.who[0])
  )) {
    lines.push(`### ${who.length === 1 ? who[0] : `${who[0]} and ${who.length - 1} more`}`, '');
    if (who.length > 1) lines.push(`Covers: ${who.join(', ')}.`, '');
    lines.push('```text', text.replace(/```/g, "'''"), '```', '');
  }
  if (missing.length) {
    lines.push('## Packages without a license file in their published source', '');
    lines.push(
      'These state their license only in their metadata. The standard text of each license they name follows the list.',
      ''
    );
    for (const p of missing) lines.push(`- ${p.name} ${p.version}: ${p.license}`);
    lines.push('');
    const ids = new Set(
      missing.flatMap((p) =>
        p.license
          .split(/[\s()/]+/)
          .filter((w) => /^[A-Za-z0-9.-]+$/.test(w) && !/^(OR|AND|WITH)$/.test(w))
      )
    );
    const corpus = [...texts.values()].map((t) => t.text);
    lines.push('## Standard license texts', '');
    for (const id of [...ids].sort()) {
      const text = standardText(id, corpus);
      if (!text) throw new Error(`no standard text for ${id}: add one to third-party-notices.mjs`);
      lines.push(`### ${id}`, '', '```text', text.replace(/```/g, "'''"), '```', '');
    }
  }
  lines.push(
    '## Source code',
    '',
    'The source code of every package above, including those under the MPL-2.0, is available at the link next to it.',
    ''
  );
  return lines.join('\n');
}

/** The standard text of a license: from the packages' own files when one holds it in full, else a fixed template. */
function standardText(id, corpus) {
  const full = {
    'Apache-2.0': (t) =>
      /^\s*Apache License\s+Version 2\.0, January 2004/.test(t) &&
      t.includes('END OF TERMS AND CONDITIONS'),
    'MPL-2.0': (t) =>
      /^\s*Mozilla Public License,? [Vv]ersion 2\.0/.test(t) && t.includes('Exhibit B'),
  }[id];
  if (full) return corpus.find(full) ?? null;
  return TEMPLATES[id] ?? null;
}

const TEMPLATES = {
  MIT: `MIT License

Copyright (c) the package's authors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  'BSD-3-Clause': `BSD 3-Clause License

Copyright (c) the package's authors

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
   disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote
   products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  Zlib: `zlib License

Copyright (c) the package's authors

This software is provided 'as-is', without any express or implied warranty. In no event will the authors be held
liable for any damages arising from the use of this software.

Permission is granted to anyone to use this software for any purpose, including commercial applications, and to alter
it and redistribute it freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not claim that you wrote the original software.
   If you use this software in a product, an acknowledgment in the product documentation would be appreciated but is
   not required.
2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original
   software.
3. This notice may not be removed or altered from any source distribution.`,
};

const text = render([...rustPackages(), ...jsPackages()]);
if (process.argv.includes('--check')) {
  const current = existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
  if (current !== text) {
    console.error(
      'desktop/THIRD-PARTY-NOTICES.md is out of date: run node desktop/scripts/third-party-notices.mjs'
    );
    process.exit(1);
  }
  console.log('third-party notices are current');
} else {
  writeFileSync(outFile, text);
  console.log(`wrote ${outFile}`);
}

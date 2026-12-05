#!/usr/bin/env node
// Points the Nix package at a published version: writes sources.json with the version and the SRI hashes of its two
// .deb files, exactly as they were uploaded.
//
//   node desktop/nix/bump-sources.mjs <version> <amd64.deb> <arm64.deb>
//
// The files must be named as published (Editmamei-Desktop_<version>_<arch>.deb), so a wrong file or version is refused.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [version, amd64, arm64] = process.argv.slice(2);
if (!version || !amd64 || !arm64) {
  console.error('usage: node desktop/nix/bump-sources.mjs <version> <amd64.deb> <arm64.deb>');
  process.exit(2);
}
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`version must look like 1.2.3, not ${version}`);
  process.exit(2);
}

function sri(file, arch) {
  const want = `Editmamei-Desktop_${version}_${arch}.deb`;
  if (basename(file) !== want) {
    console.error(`${file}: expected a file named ${want}`);
    process.exit(2);
  }
  return `sha256-${createHash('sha256').update(readFileSync(file)).digest('base64')}`;
}

const sources = { version, hashes: { amd64: sri(amd64, 'amd64'), arm64: sri(arm64, 'arm64') } };
const out = join(dirname(fileURLToPath(import.meta.url)), 'sources.json');
writeFileSync(out, `${JSON.stringify(sources, null, 2)}\n`);
console.log(`${out}: ${version}\n  amd64 ${sources.hashes.amd64}\n  arm64 ${sources.hashes.arm64}`);

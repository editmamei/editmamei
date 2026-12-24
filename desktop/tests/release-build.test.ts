// The app has usage events only in a release build with the released app's identifier (`sends_usage` in telemetry.rs). A build
// option that turned them off would make a release go quiet with nothing else to show for it, so this fails first.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const config = (name: string) => JSON.parse(read(`../src-tauri/${name}`)) as { identifier?: string };
const rust = read('../src-tauri/src/telemetry.rs');

describe('the release build', () => {
  it('keeps the identifier that has usage events', () => {
    const released = /const RELEASED_APP: &str = "([^"]+)";/.exec(rust)?.[1];
    expect(config('tauri.conf.json').identifier).toBe(released);
    expect(config('tauri.ci.conf.json').identifier).toBeUndefined();

    const workflow = read('../../.github/workflows/desktop.yml');
    const build = /\n {2}build:\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/.exec(workflow)?.[1] ?? '';
    const args = /TAURI_BUILD_ARGS: (.*)/.exec(build)?.[1];
    expect(args).toBe('--config src-tauri/tauri.ci.conf.json ${{ matrix.features }}');
    expect(build).toContain('features: --features remote');
    expect(build).not.toContain('TAURI_CONFIG');
    expect(build).not.toMatch(/identifier/);
  });

  it('has them whatever features it is built with', () => {
    expect(rust).not.toMatch(/feature\s*=/);
  });
});

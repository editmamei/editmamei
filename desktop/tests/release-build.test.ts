// The app has usage events only in a release build with the released app's identifier (`sends_usage` in telemetry.rs). A build
// option that turned them off would make a release go quiet with nothing else to show for it, so this fails first.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const at = (path: string) => new URL(path, import.meta.url);
const read = (path: string): string => readFileSync(at(path), 'utf8').replace(/\r\n/g, '\n');
const config = (name: string) => JSON.parse(read(`../src-tauri/${name}`)) as { identifier?: string };
const rust = read('../src-tauri/src/telemetry.rs');
const main = read('../src-tauri/src/main.rs');

describe('the release build', () => {
  it('keeps the identifier that has usage events', () => {
    const released = /const RELEASED_APP: &str = "([^"]+)";/.exec(rust)?.[1];
    expect(config('tauri.conf.json').identifier).toBe(released);
    // Tauri merges a config named for the platform by itself; the trial's is named on the command line.
    const configs = readdirSync(at('../src-tauri/')).filter((f) => /^tauri\..+\.conf\.json$/.test(f));
    expect(configs).toContain('tauri.ci.conf.json');
    const renamed = configs.filter((f) => config(f).identifier !== undefined);
    expect(renamed).toEqual(['tauri.remote.conf.json']);
  });

  it('is built with nothing that changes it', () => {
    const workflow = read('../../.github/workflows/desktop.yml');
    const [shared, jobs = ''] = workflow.split('\njobs:\n');
    const build = /(?:^|\n) {2}build:\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/.exec(jobs)?.[1] ?? '';
    const args = /TAURI_BUILD_ARGS: (.*)/.exec(build)?.[1];
    expect(args).toBe('--config src-tauri/tauri.ci.conf.json ${{ matrix.features }}');
    expect(build.match(/^ +features: .*$/gm)?.map((l) => l.trim())).toEqual(['features: --features remote']);
    expect(build).toMatch(/\n +run: npm run tauri -- build \$\{\{ env\.TAURI_BUILD_ARGS \}\}\n/);
    expect(shared + build).not.toContain('TAURI_CONFIG');
  });

  it('has them whatever features it is built with, and asks by identifier at the start and the uninstall', () => {
    expect(rust).not.toMatch(/feature\s*=/);
    expect(main).toMatch(/\n {8}\.manage\(telemetry::Telemetry::of_app\(&context\.config\(\)\.identifier\)\)/);
    expect(main).toMatch(/\?;\n {4}telemetry::start\(app\);\n/);
    expect(main).toMatch(/\{\n {8}telemetry::report_uninstall\(&context\.config\(\)\.identifier\);\n/);
  });
});

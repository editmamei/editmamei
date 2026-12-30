import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { REDACTED, SECRET_PATTERNS, foldPaths, scrubDeep, scrubText } from '../src/lib/report/scrub';
import { noteError, recentErrors, watchErrors } from '../src/lib/report/app-errors';
import {
  MAX_DIAGNOSTICS_BYTES,
  buildDiagnostics,
  buildDraft,
  chatFacts,
  formProblem,
  previewBody,
  type AppFacts,
  type Form
} from '../src/lib/report/report';
import { fromDataUrl } from '../src/lib/report/screenshot';
import { PATHS_TO_CLEAN } from '../../tests/fixtures/paths-to-clean';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// Fake secrets built at run time, so no key-shaped string sits in the source.
const rep = (c: string, n: number) => c.repeat(n);
const SECRETS: Record<string, string> = {
  anthropic: `sk-ant-api03-${rep('Ab3_', 20)}`,
  openai: `sk-proj-${rep('aB9-', 12)}`,
  'openai-legacy': `sk-${rep('Q7x', 16)}`,
  openrouter: `sk-or-v1-${rep('0f', 32)}`,
  gemini: `AIza${rep('Sy9_', 9)}`,
  'editmamei-ai': `emai_${rep('k3Y', 10)}`,
  license: `EDIT-${rep('A1B2', 2)}-C3D4-E5F6-A7B8-${rep('C9D0', 3)}`,
  bearer: `Bearer ${rep('tok3n.', 6)}`,
  connect: rep('9f3a', 16),
  jwt: `eyJ${rep('hbGci', 3)}.eyJ${rep('zdWIi', 3)}.${rep('SflKxw', 3)}`,
  hex: rep('deadbeef', 5),
  base64: rep('QUJDREVGR0hJSktMTU5PUA', 3) + '=='
};

describe('the secret scrubber', () => {
  for (const [name, secret] of Object.entries(SECRETS)) {
    it(`removes ${name}`, () => {
      const out = scrubText(`before ${secret} after`);
      expect(out).not.toContain(secret);
      // No long piece of the secret survives either.
      expect(out).not.toContain(secret.slice(-12));
      expect(out).toContain(REDACTED);
      expect(out.startsWith('before ')).toBe(true);
    });
  }

  it('removes token values written as fields, keeping the field name', () => {
    for (const line of [
      '"access_token":"abc123def456"',
      'refresh_token=abc123def456',
      'x-api-key: s3cr3tValue99',
      'password = hunter2hunter2',
      '"Authorization": "Basic dXNlcjpwYXNz"'
    ]) {
      const out = scrubText(line);
      expect(out, line).toContain(REDACTED);
      expect(out, line).not.toMatch(/abc123def456|s3cr3tValue99|hunter2hunter2|dXNlcjpwYXNz/);
    }
  });

  it('has a pattern for every kind of key it removes', () => {
    const names = SECRET_PATTERNS.map(([n]) => n);
    for (const n of ['anthropic', 'openai', 'openrouter', 'gemini', 'editmamei-ai', 'license', 'bearer', 'hex', 'base64']) {
      expect(names).toContain(n);
    }
  });

  it('leaves ordinary words, versions and short ids alone', () => {
    for (const text of [
      'Photoshop 2026 27.1.0 is connected',
      'ps_add_adjustment_layer failed: no document open',
      'I/O error while reading the file, read/write mode',
      'R-7F3K2Q',
      'qwen3-vl:4b-instruct',
      'https://reports.editmamei.com/v1/report',
      'max_tokens: 4096',
      'Basic adjustments for the sky, then a Bearer of good news'
    ]) {
      expect(scrubText(text)).toBe(text);
    }
  });

  it('scrubs every string and key in nested diagnostics', () => {
    const out = scrubDeep({ log: [`key ${SECRETS.anthropic}`], [SECRETS.hex]: { deep: [SECRETS.gemini] }, n: 3, ok: true });
    const text = JSON.stringify(out);
    for (const s of [SECRETS.anthropic, SECRETS.hex, SECRETS.gemini]) expect(text).not.toContain(s);
    expect((out as Record<string, unknown>).n).toBe(3);
    expect((out as Record<string, unknown>).ok).toBe(true);
  });
});

describe('path folding', () => {
  it('cuts paths down to the file name', () => {
    expect(foldPaths('opened C:\\Users\\ana\\Pictures\\wedding\\IMG_1.jpg ok')).toBe('opened IMG_1.jpg ok');
    expect(foldPaths('opened C:/Users/ana/Pictures/IMG_2.psd')).toBe('opened IMG_2.psd');
    expect(foldPaths('at \\\\nas\\photos\\clients\\acme\\shot.tif')).toBe('at shot.tif');
    expect(foldPaths('see /Users/ana/Desktop/client/look.psd now')).toBe('see look.psd now');
    expect(foldPaths('"/home/ana/work/a.xcf"')).toBe('"a.xcf"');
    expect(foldPaths('~/Pictures/Acme Corp/a.jpg')).not.toContain('Pictures');
    expect(foldPaths('file:///Users/ana/x/y.png')).toBe('y.png');
  });

  for (const [label, path] of PATHS_TO_CLEAN)
    it(`leaves only the file name: ${label}`, () => {
      expect(foldPaths(`failed reading ${path} while opening`)).toBe('failed reading x.psd while opening');
      expect(foldPaths(`{"code":"ENOENT","path":"${path}"}`)).toBe('{"code":"ENOENT","path":"x.psd"}');
    });

  it('leaves no part of the name of a quoted home folder', () => {
    for (const home of ['C:\\Users\\Jane Doe', 'C:\\\\Users\\\\Jane Doe', '/Users/Jane Doe', "/home/Jane O'Brien Doe"])
      for (const q of ["'", '"']) {
        const out = foldPaths(`scandir ${q}${home}${q} then "stop"`);
        expect(out).not.toMatch(/Jane|Brien|Doe/);
        expect(out).toMatch(/^scandir .* then "stop"$/);
      }
  });

  it('stays quick on long text that is almost a path', () => {
    for (const piece of ['\\', '\\\\a', "a' ", 'a ', "'", '/a', '~\\', 'C:\\a ', 'Users\\', 'home/a ', 'file://a/', '\\?']) {
      const start = performance.now();
      foldPaths('C:\\' + piece.repeat(4000));
      foldPaths(piece.repeat(4000));
      expect(performance.now() - start, JSON.stringify(piece)).toBeLessThan(2000);
    }
  });

  it('drops a home folder name that survives a path with spaces', () => {
    const out = foldPaths('C:\\Users\\Ana Maria\\Pictures\\a.jpg');
    expect(out).not.toContain('Ana');
    expect(out).not.toContain('Maria');
  });
});

const facts = (over: Partial<AppFacts> = {}): AppFacts => ({
  version: '0.11.16',
  screen: 'chat',
  engine: {
    status: 'ready',
    error: '',
    server_version: '1.12.0',
    tool_count: 60,
    editor: 'Photoshop',
    photoshop_found: true,
    panels: true
  },
  plan: { shown: 'free', pro_tools_listed: false },
  settings: null,
  chat: { ready: true, provider: 'editmamei-ai', model: 'inkling' },
  status: null,
  log: ['engine started', `using key ${SECRETS.anthropic}`, 'opened C:\\Users\\ana\\Pictures\\a.jpg'],
  errors: [{ at: '2026-12-05T10:00:00.000Z', message: `TypeError: ${SECRETS.openai}` }],
  ...over
});

describe('diagnostics', () => {
  it('carry the app facts and the engine bundle, scrubbed', () => {
    const d = buildDiagnostics(facts(), { schema: 1, install_id: SECRETS.connect, server_log: ['x'] });
    const text = JSON.stringify(d);
    expect(text).not.toContain(SECRETS.anthropic);
    expect(text).not.toContain(SECRETS.openai);
    expect(text).not.toContain(SECRETS.connect);
    expect(text).not.toContain('ana');
    expect(text).toContain('a.jpg');
    expect((d.app as Record<string, unknown>).version).toBe('0.11.16');
    expect((d.engine as Record<string, unknown>).schema).toBe(1);
  });

  it("leave out the engine's install id, whatever its shape", () => {
    const d = buildDiagnostics(facts(), { schema: 1, install_id: 'short-id' });
    expect(d.engine as Record<string, unknown>).not.toHaveProperty('install_id');
    expect(JSON.stringify(d)).not.toContain('short-id');
  });

  it('keep only the editor facts and AI app setup from the status report, never paths or keys', () => {
    const status = {
      editors: { photoshop: { found: true, version: '27.1', path: 'C:\\PS\\Photoshop.exe' }, gimp: { found: false, path: '/usr/bin/gimp' } },
      clients: [{ id: 'claude_desktop', name: 'Claude', detected: true, registered: true, entry: 'desktop-launcher', command: 'C:\\x\\launcher.exe' }],
      license: { activated: true, display_key: 'EDIT-XXXX', entitled: true, reason: 'granted' },
      modules: []
    } as unknown as AppFacts['status'];
    const d = buildDiagnostics(facts({ status }), null);
    const app = d.app as Record<string, unknown>;
    expect(app.editors).toEqual({ photoshop: { found: true, version: '27.1' }, gimp: { found: false } });
    expect(app.ai_apps).toEqual([{ id: 'claude_desktop', detected: true, registered: true, entry: 'desktop-launcher' }]);
    expect(JSON.stringify(d)).not.toMatch(/Photoshop\.exe|launcher\.exe|display_key|EDIT-XXXX/);
  });

  /** What a report says about the plan, for a license as the engine's status gives it. */
  const statusWith = (license: object, modules: object[]) =>
    ({ editors: { photoshop: { found: false }, gimp: { found: true } }, clients: [], license, modules }) as unknown as AppFacts['status'];
  const planOf = (license: object, modules: object[], plan: AppFacts['plan']) => {
    const status = statusWith(license, modules);
    return (buildDiagnostics(facts({ status, plan }), null).app as Record<string, unknown>).plan;
  };
  const KEYED = { activated: true, display_key: '****-A1B2C3', status: 'granted', expires_at: '2027-05-06T07:08:09.000Z', last_validated_at: '2027-01-02T03:04:05.000Z' };
  const PRO = [{ sku: 'pro', version: '2.0.0', installed_at: '2027-01-01T00:00:00.000Z' }];

  it('tell no key, a working key, a lapsed key and a key whose Pro tools did not load apart', () => {
    expect(planOf({ activated: false, entitled: false, reason: 'no-license' }, [], { shown: 'free', pro_tools_listed: false })).toEqual({
      shown: 'free',
      pro_tools_listed: false,
      pro_module: null,
      license: { key_present: false, status: null, entitled: false, reason: 'no-license', last_checked: null }
    });
    const active = { key_present: true, status: 'granted', entitled: true, reason: 'granted', last_checked: '2027-01-02' };
    expect(planOf({ ...KEYED, entitled: true, reason: 'granted' }, PRO, { shown: 'pro', pro_tools_listed: true })).toEqual({
      shown: 'pro',
      pro_tools_listed: true,
      pro_module: '2.0.0',
      license: active
    });
    expect(planOf({ ...KEYED, entitled: false, reason: 'expired' }, PRO, { shown: 'free', pro_tools_listed: true })).toEqual({
      shown: 'free',
      pro_tools_listed: true,
      pro_module: '2.0.0',
      license: { ...active, entitled: false, reason: 'expired' }
    });
    expect(planOf({ ...KEYED, entitled: true, reason: 'granted' }, [], { shown: 'free', pro_tools_listed: false })).toEqual({
      shown: 'free',
      pro_tools_listed: false,
      pro_module: null,
      license: active
    });
  });

  it('never carry the key, its masked form, or a field nobody chose to send', () => {
    const odd = { ...KEYED, entitled: true, reason: 'granted', key: SECRETS.license, customer_email: 'ana@example.com' };
    const settings = {
      telemetry: { usage: true, diagnostics: false, install_id: 'id-from-settings' },
      privacy: { send_previews_to_llm: true },
      update_check: true,
      offline: true,
      editor: 'auto',
      default_editor: 'gimp',
      some_folder: 'C:\\Users\\ana\\Work'
    } as unknown as AppFacts['settings'];
    const report = buildDiagnostics(facts({ settings, status: statusWith(odd, PRO), plan: { shown: 'pro', pro_tools_listed: true } }), null);
    const app = report.app as Record<string, unknown>;
    expect(app.settings).toEqual({ offline: true, editor: 'auto', default_editor: 'gimp' });
    expect(app.plan).toMatchObject({ license: { key_present: true, last_checked: '2027-01-02' } });
    expect(JSON.stringify(report)).not.toMatch(/A1B2C3|EDIT-|ana@|id-from-settings|03:04|2027-05/);
  });

  it('say so when the plan, the license or the settings are not known', () => {
    const app = buildDiagnostics(facts({ plan: { shown: 'unknown', pro_tools_listed: null } }), null).app as Record<string, unknown>;
    expect(app.plan).toEqual({ shown: 'unknown', pro_tools_listed: null, pro_module: null, license: null });
    expect(app.settings).toBeNull();
  });

  it('say the settings file is damaged instead of the values the engine stands in', () => {
    expect((buildDiagnostics(facts({ settings: 'unreadable' }), null).app as Record<string, unknown>).settings).toBe('unreadable');
  });

  it('read an editor that was never chosen as auto', () => {
    const settings = { editor: 'auto' } as unknown as AppFacts['settings'];
    expect((buildDiagnostics(facts({ settings }), null).app as Record<string, unknown>).settings).toEqual({ offline: false, editor: 'auto', default_editor: 'auto' });
  });

  it('are trimmed, oldest lines first, to fit the size cap', () => {
    const line = 'x'.repeat(900);
    const bundle = { desktop_log: Array.from({ length: 400 }, (_, i) => `${i} ${line}`), server_log: Array.from({ length: 400 }, () => line) };
    const d = buildDiagnostics(facts({ log: Array.from({ length: 200 }, () => line) }), bundle);
    expect(new TextEncoder().encode(JSON.stringify(d)).length).toBeLessThanOrEqual(MAX_DIAGNOSTICS_BYTES);
    const kept = (d.engine as { desktop_log: string[] }).desktop_log;
    expect(kept.at(-1)?.startsWith('399 ')).toBe(true);
  });
});

describe('the chat in a report', () => {
  const s = { provider: 'editmamei', editmameiModel: 'inkling', anthropicModel: 'claude-x', ollamaModel: '' } as const;
  const byAddress = { ...s, provider: 'openai-compatible' } as const;
  const PRIVATE = { base_url: 'https://ai.acme-studio.example/v1', model: 'house-model' };
  const EM_KEY = 'https://ai.editmamei.com/v1';
  /** Stands in for the Rust rule and shows what it was asked. */
  const rule = vi.fn(async (kind: string, model: string): Promise<string | null> => `${kind}|${model}`);

  it('names the provider and model of each kind, the model by the Rust rule', async () => {
    expect(await chatFacts(s, undefined, true, rule)).toEqual({ ready: true, provider: 'editmamei-ai', model: 'inkling' });
    expect(await chatFacts({ ...s, provider: 'anthropic' }, undefined, true, rule)).toMatchObject({ provider: 'anthropic', model: 'anthropic|claude-x' });
    expect(await chatFacts({ ...s, provider: 'ollama', ollamaModel: 'mine' }, undefined, true, rule)).toMatchObject({ provider: 'ollama', model: 'ollama|mine' });
    expect(await chatFacts(byAddress, { base_url: 'https://openrouter.ai/api/v1', model: 'a/b' }, true, rule)).toMatchObject({ provider: 'openrouter', model: 'openrouter|a/b' });
  });

  it('keeps only our own model names for an Editmamei AI key', async () => {
    for (const [model, sent] of [['editmamei-ai', 'editmamei-ai'], ['haiku', 'custom'], ['house-model', 'custom']]) {
      expect(await chatFacts(byAddress, { base_url: EM_KEY, model }, true, rule)).toMatchObject({ provider: 'editmamei-ai-key', model: sent });
    }
  });

  it('never holds the address of a provider someone added, nor the name they gave a model', async () => {
    const c = await chatFacts(byAddress, PRIVATE, true, async () => 'custom');
    expect(c).toEqual({ ready: true, provider: 'other', model: 'custom' });
    // With no answer from the rule the name is left out, never passed on.
    expect(await chatFacts(byAddress, PRIVATE, true, async () => null)).toMatchObject({ provider: 'other', model: null });
  });

  it('tells a chat with no model set up, and one still looking', async () => {
    expect(await chatFacts({ ...s, provider: 'ollama' }, undefined, false, rule)).toEqual({ ready: false, provider: 'ollama', model: null });
    expect(await chatFacts(byAddress, undefined, null, rule)).toEqual({ ready: null, provider: null, model: null });
  });
});

const form = (over: Partial<Form> = {}): Form => ({
  kind: 'bug',
  description: '  TEST it broke  ',
  email: '',
  includeDiagnostics: true,
  includeScreenshot: false,
  ...over
});

describe('the draft', () => {
  const diag = { app: { version: '1' } };
  const shot = { type: 'image/jpeg' as const, data: 'AAAA' };

  it('leaves out the picture unless it is turned on, and the email unless given', () => {
    const d = buildDraft(form(), diag, shot);
    expect(d).toEqual({ kind: 'bug', description: 'TEST it broke', diagnostics: diag });
    expect(buildDraft(form({ includeScreenshot: true, email: ' me@example.com ' }), diag, shot)).toEqual({
      kind: 'bug',
      description: 'TEST it broke',
      diagnostics: diag,
      screenshot: shot,
      contact_email: 'me@example.com'
    });
  });

  it('passes only the picture fields Rust accepts, not the preview URL the window keeps', () => {
    const withUrl = { ...shot, url: 'data:image/jpeg;base64,AAAA' };
    const d = buildDraft(form({ includeScreenshot: true }), diag, withUrl);
    expect(Object.keys(d.screenshot ?? {}).sort()).toEqual(['data', 'type']);
  });

  it('leaves out diagnostics when they are turned off', () => {
    expect(buildDraft(form({ includeDiagnostics: false }), diag, null).diagnostics).toBeUndefined();
  });

  it('scrubs keys out of the description too', () => {
    expect(buildDraft(form({ description: `my key is ${SECRETS.anthropic}` }), null, null).description).not.toContain(SECRETS.anthropic);
  });

  it('previews exactly the server fields, with the picture shown by size', () => {
    const meta = { install_id: '0'.repeat(32), app_version: '0.11.16', os: 'win32', arch: 'x64', offline: false };
    const p = previewBody(buildDraft(form({ includeScreenshot: true }), diag, shot), meta);
    expect(Object.keys(p).sort()).toEqual(['app_version', 'arch', 'description', 'diagnostics', 'install_id', 'kind', 'os', 'screenshot']);
    expect(JSON.stringify(p)).not.toContain('AAAA');
  });

  it('checks the form in plain words', () => {
    expect(formProblem(form({ description: '   ' }))).toMatch(/Say what happened/);
    // Words, not one long run, which the scrubber would take for encoded data.
    const words = (n: number) => 'a '.repeat(n).slice(0, n);
    expect(formProblem(form({ description: words(5001) }))).toMatch(/under 5,000/);
    // A key near the limit is replaced by a longer marker; the check counts what is sent.
    expect(formProblem(form({ description: words(4985) + ' token=abcdef' }))).toMatch(/under 5,000/);
    expect(formProblem(form({ description: words(5000) }))).toBeNull();
    expect(formProblem(form({ email: 'not an email' }))).toMatch(/email/);
    // Hidden control and text-direction characters, the set Rust refuses, each get their own sentence.
    for (const code of [0x01, 0x1f, 0x7f, 0x85, 0x200e, 0x200f, 0x061c, 0x202a, 0x202e, 0x2066, 0x2069]) {
      const email = `a${String.fromCharCode(code)}b@example.com`;
      expect(formProblem(form({ email })), code.toString(16)).toMatch(/hidden characters/);
    }
    expect(formProblem(form({ email: 'me@example.com' }))).toBeNull();
  });
});

describe("the window's own errors", () => {
  it('are kept, capped and copied out', () => {
    for (let i = 0; i < 40; i++) noteError(new Error(`boom ${i}`));
    const errs = recentErrors();
    expect(errs).toHaveLength(30);
    expect(errs.at(-1)?.message).toBe('Error: boom 39');
    errs[0].message = 'changed';
    expect(recentErrors()[0].message).not.toBe('changed');
  });

  it('come from uncaught errors and unhandled rejections', () => {
    const handlers: Record<string, (e: unknown) => void> = {};
    watchErrors({ addEventListener: ((t: string, h: (e: unknown) => void) => (handlers[t] = h)) as Window['addEventListener'] });
    handlers.error({ error: new TypeError('bad thing') });
    handlers.unhandledrejection({ reason: 'rejected thing' });
    const last = recentErrors().slice(-2).map((e) => e.message);
    expect(last).toEqual(['TypeError: bad thing', 'rejected thing']);
  });
});

describe('the picture', () => {
  it('reads only PNG or JPEG data URLs and works out the decoded size', () => {
    expect(fromDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toEqual({ type: 'image/jpeg', data: '/9j/4AAQ', bytes: 6 });
    expect(fromDataUrl('data:image/png;base64,iVBORw==')?.bytes).toBe(4);
    expect(fromDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(fromDataUrl('data:text/html,<script>')).toBeNull();
  });
});

describe('the report dialog', () => {
  const src = read('../src/lib/report/ReportDialog.svelte');

  it('never renders report text as HTML', () => {
    for (const f of readdirSync(fileURLToPath(new URL('../src/lib/report/', import.meta.url)))) {
      expect(read(`../src/lib/report/${f}`), f).not.toContain('{@html');
    }
  });

  it('has the picture off by default, with the warning', () => {
    expect(src).toMatch(/includeScreenshot: false/);
    expect(src).toContain('It may show your photo or your chat.');
  });

  it('can be sent when the diagnostics fail: the details Rust adds are read on their own', () => {
    expect(src).toContain('meta = await reportMeta();');
    expect(src).toContain('diagnostics = await details;');
    expect(src).toContain('disabled={busy || gathering || !meta}');
  });

  it('offers only saving to a file in offline mode', () => {
    expect(src).toContain('Save report to a file');
    expect(src).toMatch(/if \(offline\) savedPath = await saveReport\(draft\);\s*else sentId = await sendReport\(draft\);/);
  });

  it('shows the report id with a Copy button and how to have it deleted', () => {
    expect(src).toContain('<CopyLine text={sentId} testid="report-id" />');
    expect(src).toMatch(/delete the report/);
  });

  it('is a modal dialog, so Escape closes it and focus stays inside', () => {
    expect(src).toContain('dialog.showModal()');
    expect(src).toContain('onclose={close}');
  });

  it('is reachable from the sidebar, from Home and from Settings', () => {
    expect(read('../src/lib/Sidebar.svelte')).toContain('onclick={openReport}');
    expect(read('../src/screens/Home.svelte')).toContain('onclick={openReport}');
    expect(read('../src/screens/Health.svelte')).toContain('onclick={openReport}');
  });
});

describe('the network', () => {
  it('stays in Rust: the window CSP still allows no outside address', () => {
    const csp = JSON.parse(read('../src-tauri/tauri.conf.json')).app.security.csp as string;
    const connect = csp.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '';
    expect(connect).not.toMatch(/https:/);
    expect(read('../src-tauri/src/report.rs')).toContain('pub const DEFAULT_ENDPOINT: &str = "https://reports.editmamei.com/v1/report";');
  });
});

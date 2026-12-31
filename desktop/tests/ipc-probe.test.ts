// The panel-isolation check (src-tauri/src/ipc_probe.js) proves something only while its frame is built like a real panel:
// the same CSP and the same sandbox. This test fails when either drifts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PANEL_CSP } from '../src/lib/panel-host';

const probe = readFileSync(new URL('../src-tauri/src/ipc_probe.js', import.meta.url), 'utf8');
const host = (name: string) => readFileSync(new URL(`../src/lib/${name}.svelte`, import.meta.url), 'utf8');

describe('the panel-isolation probe', () => {
  it('uses the panel CSP', () => {
    const list = /const PANEL_CSP = (\[[\s\S]*?\])\.join\('; '\);/.exec(probe);
    expect(list).not.toBeNull();
    const parts = new Function('return ' + list![1])() as string[];
    expect(parts.join('; ')).toBe(PANEL_CSP);
  });

  it.each([
    ['panel', 'PanelHost', 'allow-scripts'],
    ['photos', 'PhotosFrame', 'allow-scripts allow-forms']
  ])('uses the sandbox of the %s frame, and the CSP as its attribute and meta', (which, name, sandbox) => {
    const panel = /<iframe[\s\S]*?sandbox="([^"]*)"/.exec(host(name));
    const mine = new RegExp(`const SANDBOXES = \\{.*\\b${which}: '([^']*)'`).exec(probe);
    expect(panel?.[1]).toBe(sandbox);
    expect(mine?.[1]).toBe(sandbox);
    expect(host(name)).toContain('{...{ csp: PANEL_CSP }}');
    expect(probe).toContain("f.setAttribute('sandbox', sandbox);");
    expect(probe).toContain("f.setAttribute('csp', PANEL_CSP);");
    expect(probe).toContain('<meta http-equiv="Content-Security-Policy" content="');
  });

  it('tries every raw route, and a main-frame control', () => {
    for (const route of [
      "'internals.invoke'",
      "'internals.postMessage'",
      "'ipc.postMessage'",
      "'chrome.webview'",
      "'webkit.ipc'",
      "'ipc://localhost/chat_save'",
      "'http://ipc.localhost/chat_save'",
      'send.submit();'
    ]) {
      expect(probe).toContain(route);
    }
    expect(probe).toContain("save('N3 CONTROL main frame'");
  });
});

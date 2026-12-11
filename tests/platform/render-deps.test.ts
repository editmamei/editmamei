import { describe, it, expect } from 'vitest';
import {
  checkRenderDeps,
  DESKTOP_LINUX_HELPER,
  ensureRenderDeps,
  formatRenderDepsProblems,
  installWebView2,
  isMicrosoftDownload,
  isMicrosoftSignature,
  makeRenderHelperReady,
  NO_HELPER,
  preferSystemCopy,
  SYSTEM_LINUX_HELPER,
  WEBVIEW2_BOOTSTRAPPER_URL,
  webView2Version,
  type RenderDepsSystem,
} from '@editmamei/platform/render-deps.ts';

const MS_SIG =
  'Valid|CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US|CN=Microsoft Code Signing PCA 2011, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const REG_FOUND =
  '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}\r\n    pv    REG_SZ    131.0.2903.86\r\n';

interface Call {
  command: string;
  args: readonly string[];
  env?: Record<string, string | undefined>;
}

interface FakeOptions {
  platform?: string;
  env?: Record<string, string | undefined>;
  files?: string[];
  /** Files this process may not run. */
  noExec?: string[];
  /** The PowerShell signature check throws instead of answering. */
  psThrows?: boolean;
  texts?: Record<string, string>;
  /** reg.exe answers, in order; the last repeats. */
  reg?: { stdout: string; exitCode: number }[];
  signature?: string;
  setupExit?: number;
  /** Installs the runtime when the setup runs (so the recheck finds it). */
  setupInstalls?: boolean;
  response?: () => Response;
}

/** A system double that records every command, download and temp dir. */
function fakeSystem(o: FakeOptions = {}) {
  const calls: Call[] = [];
  const fetched: string[] = [];
  const written: string[] = [];
  const removed: string[] = [];
  let installed = false;
  let regIndex = 0;
  const sys: RenderDepsSystem = {
    platform: o.platform ?? 'win32',
    env: o.env ?? { SystemRoot: 'C:\\Windows' },
    exists: (p) => (o.files ?? []).includes(p),
    executable: (p) => !(o.noExec ?? []).includes(p),
    readText: (p) => o.texts?.[p],
    run: async (command, args, opts) => {
      calls.push({ command, args, env: opts.env });
      if (command.endsWith('reg.exe')) {
        if (installed) return { stdout: REG_FOUND, exitCode: 0 };
        const answers = o.reg ?? [{ stdout: '', exitCode: 1 }];
        const a = answers[Math.min(regIndex++, answers.length - 1)]!;
        return a;
      }
      if (command.endsWith('powershell.exe') && o.psThrows) throw new Error('spawn failed');
      if (command.endsWith('powershell.exe')) return { stdout: o.signature ?? MS_SIG, exitCode: 0 };
      if (o.setupInstalls ?? true) installed = (o.setupExit ?? 0) === 0;
      return { stdout: '', exitCode: o.setupExit ?? 0 };
    },
    fetch: (async (url: string) => {
      fetched.push(url);
      return (
        o.response?.() ??
        fakeResponse(
          new Uint8Array([0x4d, 0x5a, 1, 2]),
          'https://msedge.sf.dl.delivery.mp.microsoft.com/x/setup.exe'
        )
      );
    }) as typeof fetch,
    makeTempDir: () => 'T:\\tmp\\wv2',
    writeFile: (p) => {
      written.push(p);
    },
    removeDir: (p) => {
      removed.push(p);
    },
  };
  return { sys, calls, fetched, written, removed };
}

function fakeResponse(bytes: Uint8Array, url: string, status = 200): Response {
  const res = new Response(new Uint8Array(bytes), { status });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

describe('webView2Version', () => {
  it('reads pv from the first EdgeUpdate key that has it', async () => {
    const { sys, calls } = fakeSystem({
      reg: [
        { stdout: '', exitCode: 1 },
        { stdout: REG_FOUND, exitCode: 0 },
      ],
    });
    expect(await webView2Version(sys)).toBe('131.0.2903.86');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.command).toBe('C:\\Windows\\System32\\reg.exe');
  });

  it('treats 0.0.0.0 and a missing key as not installed', async () => {
    const zero = REG_FOUND.replace('131.0.2903.86', '0.0.0.0');
    expect(await webView2Version(fakeSystem({ reg: [{ stdout: zero, exitCode: 0 }] }).sys)).toBe(
      undefined
    );
    expect(await webView2Version(fakeSystem().sys)).toBeUndefined();
  });
});

describe('isMicrosoftDownload', () => {
  it.each([
    ['https://go.microsoft.com/fwlink/p/?LinkId=2124703', true],
    ['https://msedge.sf.dl.delivery.mp.microsoft.com/a/b.exe', true],
    ['https://microsoft.com/x', true],
    ['http://go.microsoft.com/x', false],
    ['https://evilmicrosoft.com/x', false],
    ['https://microsoft.com.evil.example/x', false],
    ['not a url', false],
  ])('%s → %s', (url, ok) => {
    expect(isMicrosoftDownload(url)).toBe(ok);
  });
});

describe('isMicrosoftSignature', () => {
  it('accepts a valid signature issued to Microsoft by a Microsoft CA', () => {
    expect(isMicrosoftSignature(MS_SIG)).toBe(true);
  });

  it.each([
    ['an unsigned file', 'NotSigned||'],
    ['a tampered file', MS_SIG.replace('Valid', 'HashMismatch')],
    [
      'another signer',
      'Valid|CN=Contoso, O=Contoso|CN=Microsoft Code Signing PCA 2011, O=Microsoft Corporation',
    ],
    [
      'a Microsoft name from another CA',
      'Valid|CN=Microsoft Corporation, O=Microsoft Corporation|CN=Corp Root CA, O=Corp',
    ],
    [
      'a look-alike common name',
      'Valid|CN=Microsoft Corporation Ltd, O=Microsoft Corporation Ltd|CN=PCA, O=Microsoft Corporation',
    ],
    ['an empty line', ''],
  ])('refuses %s', (_label, line) => {
    expect(isMicrosoftSignature(line)).toBe(false);
  });
});

describe('installWebView2', () => {
  it('downloads, checks the signature with the path in the environment, runs silently and rechecks', async () => {
    const { sys, calls, fetched, written, removed } = fakeSystem();
    await installWebView2(sys);
    expect(fetched).toEqual([WEBVIEW2_BOOTSTRAPPER_URL]);
    const setup = written[0]!;
    expect(setup).toMatch(/MicrosoftEdgeWebview2Setup\.exe$/);
    const ps = calls.find((c) => c.command.endsWith('powershell.exe'))!;
    expect(ps.command).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(ps.env?.EDITMAMEI_WEBVIEW2_SETUP).toBe(setup);
    expect(ps.args.join(' ')).not.toContain(setup);
    const run = calls.find((c) => c.command === setup)!;
    expect(run.args).toEqual(['/silent', '/install']);
    expect(calls.indexOf(ps)).toBeLessThan(calls.indexOf(run));
    expect(removed).toEqual(['T:\\tmp\\wv2']);
  });

  it('refuses a download that did not come from microsoft.com, before writing anything', async () => {
    const { sys, calls, written } = fakeSystem({
      response: () => fakeResponse(new Uint8Array([1]), 'https://cdn.example.com/setup.exe'),
    });
    await expect(installWebView2(sys)).rejects.toThrow(/microsoft\.com/);
    expect(written).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('never runs an installer whose signature is not Microsoft’s, and removes it', async () => {
    const { sys, calls, removed } = fakeSystem({ signature: 'NotSigned||' });
    await expect(installWebView2(sys)).rejects.toThrow(/not signed by Microsoft/);
    expect(calls.some((c) => c.command.endsWith('.exe') && c.args.includes('/install'))).toBe(
      false
    );
    expect(removed).toEqual(['T:\\tmp\\wv2']);
  });

  it('refuses an oversized download', async () => {
    const big = new Uint8Array(17 * 1024 * 1024);
    const { sys, written } = fakeSystem({
      response: () => fakeResponse(big, 'https://go.microsoft.com/x'),
    });
    await expect(installWebView2(sys)).rejects.toThrow(/larger than expected/);
    expect(written).toEqual([]);
  });

  it('reports a failed HTTP answer and a failed installer', async () => {
    const bad = fakeSystem({
      response: () => fakeResponse(new Uint8Array(), 'https://go.microsoft.com/x', 503),
    });
    await expect(installWebView2(bad.sys)).rejects.toThrow(/answered 503/);
    const failed = fakeSystem({ setupExit: 1603 });
    await expect(installWebView2(failed.sys)).rejects.toThrow(/code 1603/);
    expect(failed.removed).toEqual(['T:\\tmp\\wv2']);
  });

  it('removes the download when the signature check cannot start', async () => {
    const { sys, calls, removed } = fakeSystem({ psThrows: true });
    await expect(installWebView2(sys)).rejects.toThrow(/spawn failed/);
    expect(calls.some((c) => c.args.includes('/install'))).toBe(false);
    expect(removed).toEqual(['T:\\tmp\\wv2']);
  });

  it('says the signature could not be checked when PowerShell answers nothing usable', async () => {
    const { sys, calls } = fakeSystem({
      signature:
        'Cannot invoke method. Method invocation is supported only on core types in this language mode.',
    });
    await expect(installWebView2(sys)).rejects.toThrow(
      /could not check the downloaded installer's signature/
    );
    expect(calls.some((c) => c.args.includes('/install'))).toBe(false);
  });

  it('fails when the installer exits cleanly but the runtime is still missing', async () => {
    const { sys } = fakeSystem({ setupInstalls: false });
    await expect(installWebView2(sys)).rejects.toThrow(/still not installed/);
  });
});

describe('checkRenderDeps and ensureRenderDeps on Windows', () => {
  it('is ready when WebView2 is installed', async () => {
    const { sys } = fakeSystem({ reg: [{ stdout: REG_FOUND, exitCode: 0 }] });
    expect(await checkRenderDeps('C:\\h.exe', sys)).toEqual({ problems: [], installable: false });
    expect(await ensureRenderDeps('C:\\h.exe', { online: true, sys })).toEqual([]);
  });

  it('installs WebView2 when it is missing and online', async () => {
    const { sys, fetched } = fakeSystem();
    const seen: string[] = [];
    const problems = await ensureRenderDeps('C:\\h.exe', {
      online: true,
      sys,
      onInstalling: (what) => seen.push(what),
    });
    expect(problems).toEqual([]);
    expect(fetched).toHaveLength(1);
    expect(seen).toEqual(['the Microsoft Edge WebView2 Runtime']);
  });

  it('downloads nothing in offline mode and says how to fix it', async () => {
    const { sys, fetched } = fakeSystem();
    const problems = await ensureRenderDeps('C:\\h.exe', { online: false, sys });
    expect(fetched).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.what).toMatch(/offline mode is on/);
  });

  it('turns a failed install into a problem with the manual route', async () => {
    const { sys } = fakeSystem({ signature: 'NotSigned||' });
    const problems = await ensureRenderDeps('C:\\h.exe', { online: true, sys });
    expect(problems[0]!.what).toMatch(
      /installing it failed: the downloaded installer is not signed/
    );
    expect(problems[0]!.fix).toMatch(/developer\.microsoft\.com/);
  });
});

describe('checkRenderDeps on Linux', () => {
  const HELPER =
    "/home/ann/.npm/_npx/ab'c/node_modules/editmamei/dist/bin/editmamei-render-linux-x64";
  const ALL = [
    '/usr/lib/x86_64-linux-gnu/libwebkit2gtk-4.1.so.0',
    '/usr/bin/bwrap',
    '/usr/bin/Xvfb',
    '/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstx264.so',
    '/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstvideoparsersbad.so',
    '/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstisomp4.so',
  ];
  const ubuntu = { '/etc/os-release': 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n' };
  const linux = (o: FakeOptions) => fakeSystem({ platform: 'linux', env: {}, ...o }).sys;
  const RESTRICTED = { '/proc/sys/kernel/apparmor_restrict_unprivileged_userns': '1\n' };

  it('is ready with everything installed and no namespace restriction', async () => {
    expect((await checkRenderDeps(HELPER, linux({ files: ALL, texts: ubuntu }))).problems).toEqual(
      []
    );
  });

  it('names the packages for the distribution', async () => {
    const deb = await checkRenderDeps(HELPER, linux({ files: [], texts: ubuntu }));
    expect(deb.problems[0]!.fix).toBe(
      'sudo apt install libwebkit2gtk-4.1-0 bubblewrap xvfb gstreamer1.0-plugins-ugly gstreamer1.0-plugins-bad gstreamer1.0-plugins-good'
    );
    const fedora = await checkRenderDeps(
      HELPER,
      linux({ files: [], texts: { '/etc/os-release': 'ID=fedora\n' } })
    );
    expect(fedora.problems[0]!.fix).toBe(
      'sudo dnf install webkit2gtk4.1 bubblewrap xorg-x11-server-Xvfb gstreamer1-plugin-openh264 gstreamer1-plugins-bad-free gstreamer1-plugins-good'
    );
    const other = await checkRenderDeps(HELPER, linux({ files: [] }));
    expect(other.problems[0]!.fix).toMatch(/your system's package manager/);
    expect(deb.installable).toBe(false);
  });

  it('does not ask for Xvfb inside a desktop session', async () => {
    const r = await checkRenderDeps(
      HELPER,
      linux({
        env: { WAYLAND_DISPLAY: 'wayland-0' },
        files: ALL.filter((f) => f !== '/usr/bin/Xvfb'),
        texts: ubuntu,
      })
    );
    expect(r.problems).toEqual([]);
  });

  it('asks for an H.264 encoder when GStreamer has none, and takes openh264 as one', async () => {
    const files = ALL.filter((f) => !f.endsWith('x264.so'));
    const none = await checkRenderDeps(HELPER, linux({ files, texts: ubuntu }));
    expect(none.problems).toEqual([
      {
        what: 'The render helper needs an H.264 encoder for GStreamer (needed for MP4 video).',
        fix: 'sudo apt install gstreamer1.0-plugins-ugly',
      },
    ]);
    const openh264 = await checkRenderDeps(
      HELPER,
      linux({ files: [...files, '/usr/lib64/gstreamer-1.0/libgstopenh264.so'], texts: ubuntu })
    );
    expect(openh264.problems).toEqual([]);
  });

  it("asks for GStreamer's H.264 parser and MP4 muxer when they are missing", async () => {
    const files = ALL.filter((f) => !/videoparsersbad|isomp4/.test(f));
    const r = await checkRenderDeps(HELPER, linux({ files, texts: ubuntu }));
    expect(r.problems).toEqual([
      {
        what: "The render helper needs GStreamer's H.264 parser (needed for MP4 video), GStreamer's MP4 muxer (needed for MP4 video).",
        fix: 'sudo apt install gstreamer1.0-plugins-bad gstreamer1.0-plugins-good',
      },
    ]);
  });

  it('prints the AppArmor commands with the helper path quoted', async () => {
    const r = await checkRenderDeps(
      HELPER,
      linux({ files: ALL, texts: { ...ubuntu, ...RESTRICTED } })
    );
    expect(r.problems).toHaveLength(1);
    const lines = r.problems[0]!.fix.split('\n');
    expect(lines[0]).toBe(
      `sudo install -D -m 755 '/home/ann/.npm/_npx/ab'\\''c/node_modules/editmamei/dist/bin/editmamei-render-linux-x64' ${SYSTEM_LINUX_HELPER}`
    );
    expect(lines[1]).toContain(
      `profile editmamei-render-engine ${SYSTEM_LINUX_HELPER} flags=(unconfined)`
    );
    expect(lines[1]).toContain('userns,');
    expect(lines[2]).toBe('sudo apparmor_parser -r /etc/apparmor.d/editmamei-render-engine');
  });

  it('accepts the helper copies that a profile covers', async () => {
    const texts = { ...ubuntu, ...RESTRICTED };
    const desktop = await checkRenderDeps(
      DESKTOP_LINUX_HELPER,
      linux({ files: [...ALL, '/etc/apparmor.d/editmamei-render'], texts })
    );
    expect(desktop.problems).toEqual([]);
    const system = await checkRenderDeps(
      SYSTEM_LINUX_HELPER,
      linux({ files: [...ALL, '/etc/apparmor.d/editmamei-render-engine'], texts })
    );
    expect(system.problems).toEqual([]);
  });

  it('does not copy the root-owned helper onto itself when only the profile is missing', async () => {
    const r = await checkRenderDeps(
      SYSTEM_LINUX_HELPER,
      linux({ files: ALL, texts: { ...ubuntu, ...RESTRICTED } })
    );
    const lines = r.problems[0]!.fix.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('sudo tee /etc/apparmor.d/editmamei-render-engine');
  });

  it('asks only for a fresh copy when the profile exists but the copy is from another version', async () => {
    const r = await checkRenderDeps(
      HELPER,
      linux({
        files: [...ALL, '/etc/apparmor.d/editmamei-render-engine'],
        texts: { ...ubuntu, ...RESTRICTED },
      })
    );
    expect(r.problems[0]!.what).toMatch(/from another Editmamei version/);
    expect(r.problems[0]!.fix.split('\n')).toHaveLength(1);
  });
});

describe('the helper must be runnable', () => {
  it('asks for chmod on a helper this process cannot run, with the path quoted', async () => {
    const helper = '/opt/my npm/editmamei-render-darwin-arm64';
    const r = await checkRenderDeps(
      helper,
      fakeSystem({ platform: 'darwin', noExec: [helper] }).sys
    );
    expect(r.problems).toEqual([
      {
        what: 'The render helper is installed without permission to run.',
        fix: `sudo chmod 755 '${helper}'`,
      },
    ]);
  });
});

describe('checkRenderDeps on macOS', () => {
  it('needs nothing', async () => {
    expect(await checkRenderDeps('/h', fakeSystem({ platform: 'darwin' }).sys)).toEqual({
      problems: [],
      installable: false,
    });
  });
});

describe('makeRenderHelperReady', () => {
  it('checks once while ready, shares a running check, and checks again after a failure', async () => {
    let online = false;
    const { sys, calls } = fakeSystem();
    const ready = makeRenderHelperReady(
      () => 'C:\\h.exe',
      () => online,
      sys
    );

    const [a, b] = await Promise.all([ready(), ready()]);
    expect(a).toMatch(/offline mode is on/);
    expect(b).toBe(a);
    const afterFirst = calls.length;

    online = true;
    expect(await ready()).toBeUndefined();
    expect(calls.length).toBeGreaterThan(afterFirst);

    const settled = calls.length;
    expect(await ready()).toBeUndefined();
    expect(calls.length).toBe(settled);
  });
});

describe('makeRenderHelperReady, more', () => {
  it('answers that there is no helper without checking or installing anything', async () => {
    const { sys, calls, fetched } = fakeSystem();
    const ready = makeRenderHelperReady(
      () => undefined,
      () => true,
      sys
    );
    expect(await ready()).toBe(NO_HELPER);
    expect(calls).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it('tries the install once per process, then only checks until the runtime appears', async () => {
    let reg = { stdout: '', exitCode: 1 };
    const fake = fakeSystem({ signature: 'NotSigned||' });
    const run = fake.sys.run;
    fake.sys.run = async (command, args, opts) =>
      command.endsWith('reg.exe') ? reg : run(command, args, opts);
    const ready = makeRenderHelperReady(
      () => 'C:\\h.exe',
      () => true,
      fake.sys
    );

    expect(await ready()).toMatch(/installing it failed/);
    expect(fake.fetched).toHaveLength(1);
    expect(await ready()).toMatch(/editmamei repair/);
    expect(fake.fetched).toHaveLength(1);

    reg = { stdout: REG_FOUND, exitCode: 0 };
    expect(await ready()).toBeUndefined();
  });
});

describe('preferSystemCopy', () => {
  it('uses the root-owned copy only while it matches the bundled helper', () => {
    const digests = (sys?: string, bundled?: string) => (p: string) =>
      p === SYSTEM_LINUX_HELPER ? sys : bundled;
    expect(preferSystemCopy('/b/h', digests('aa', 'aa'))).toBe(SYSTEM_LINUX_HELPER);
    expect(preferSystemCopy('/b/h', digests('aa', 'bb'))).toBe('/b/h');
    expect(preferSystemCopy('/b/h', digests(undefined, 'bb'))).toBe('/b/h');
    expect(preferSystemCopy('/b/h', digests(undefined, undefined))).toBe('/b/h');
  });
});

describe('formatRenderDepsProblems', () => {
  it('puts each fix under its problem', () => {
    expect(
      formatRenderDepsProblems([
        { what: 'A is missing.', fix: 'install a' },
        { what: 'B is missing.', fix: 'install b' },
      ])
    ).toBe('A is missing.\nFix:\ninstall a\n\nB is missing.\nFix:\ninstall b');
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadSettings,
  saveSettings,
  settingsPath,
  mintInstallId,
  applyDesktopToggles,
  applyEditorEnvOverride,
  featureDetailsEnabled,
  readDefaultEditor,
  readTeam,
  setFeatureDetails,
  isOffline,
  setOffline,
  type Settings,
} from '@editmamei/core/settings.ts';
import { FEATURES_QUESTION } from '@editmamei/core/consent-questions.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'editmamei-settings-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('mintInstallId', () => {
  it('produces a 32-char hex id that matches the server id pattern', () => {
    const id = mintInstallId();
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/); // server INSTALL_ID pattern
  });
  it('is unique per call', () => {
    expect(mintInstallId()).not.toBe(mintInstallId());
  });
});

describe('loadSettings — first run', () => {
  it('creates the file with defaults and a minted install_id, flagged created', () => {
    const { settings, created } = loadSettings({ dir });
    expect(created).toBe(true);
    expect(existsSync(settingsPath({ dir }))).toBe(true);
    expect(settings.telemetry.usage).toBe(true); // opt-out default
    expect(settings.telemetry.diagnostics).toBe(false); // opt-in default
    expect(settings.privacy.send_previews_to_llm).toBe(true);
    expect(settings.ps_path).toBeNull();
    expect(settings.update_check).toBe(true); // opt-out default
    expect(settings.editor).toBe('auto'); // the settled default, matching detect-editors' matrix
    expect(settings.gimp_path).toBeNull();
    expect(settings.telemetry.install_id).toMatch(/^[a-f0-9]{32}$/);
  });

  it('keeps a stable install_id across loads and is not created on the second load', () => {
    const first = loadSettings({ dir });
    const second = loadSettings({ dir });
    expect(second.created).toBe(false);
    expect(second.settings.telemetry.install_id).toBe(first.settings.telemetry.install_id);
  });
});

describe('loadSettings — existing / malformed', () => {
  it('merges missing keys onto defaults while preserving user values + id', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({
        telemetry: { usage: false, install_id: 'abc123def45600000000000000000000' },
      }),
      'utf8'
    );
    const { settings } = loadSettings({ dir });
    expect(settings.telemetry.usage).toBe(false); // preserved
    expect(settings.telemetry.diagnostics).toBe(false); // defaulted
    expect(settings.telemetry.install_id).toBe('abc123def45600000000000000000000'); // preserved
    expect(settings.privacy.send_previews_to_llm).toBe(true); // defaulted
    expect(settings.automation.allow_execute_script).toBe(true); // defaulted
    expect(settings.update_check).toBe(true); // defaulted for an older file lacking the key
    expect(settings.editor).toBe('auto'); // defaulted for an older file lacking the key
    expect(settings.gimp_path).toBeNull();
  });

  it('preserves an explicit editor pin + gimp_path from disk', async () => {
    // Absolute on whichever OS runs the suite (the load-time check uses host path rules).
    const gimpPath = join(dir, 'tools', 'gimp-console-3.2.exe');
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({
        editor: 'gimp',
        gimp_path: gimpPath,
        telemetry: { install_id: 'beef0000000000000000000000000000' },
      }),
      'utf8'
    );
    const { settings } = loadSettings({ dir });
    expect(settings.editor).toBe('gimp');
    expect(settings.gimp_path).toBe(gimpPath);
  });

  it.each([
    ['a relative path', 'tools/gimp-console-3.2.exe'],
    ['a UNC share', '\\\\server\\share\\gimp-console-3.2.exe'],
  ])(
    'drops a hand-edited gimp_path that is %s back to auto-detect instead of spawning it',
    async (_label, gimpPath) => {
      await writeFile(
        settingsPath({ dir }),
        JSON.stringify({
          gimp_path: gimpPath,
          telemetry: { install_id: 'beef0000000000000000000000000000' },
        }),
        'utf8'
      );
      const { settings } = loadSettings({ dir });
      expect(settings.gimp_path).toBeNull();
    }
  );

  it('falls back editor to the default on an unrecognized value rather than throwing', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({
        editor: 'nonsense',
        telemetry: { install_id: 'beef0000000000000000000000000000' },
      }),
      'utf8'
    );
    const { settings } = loadSettings({ dir });
    expect(settings.editor).toBe('auto');
  });

  it('preserves an explicit update_check=false from disk', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({
        update_check: false,
        telemetry: { install_id: 'beef0000000000000000000000000000' },
      }),
      'utf8'
    );
    const { settings } = loadSettings({ dir });
    expect(settings.update_check).toBe(false); // preserved, not re-defaulted
  });

  it('mints + persists an install_id for a hand-created file that lacks one', async () => {
    await writeFile(settingsPath({ dir }), JSON.stringify({ telemetry: { usage: true } }), 'utf8');
    const { settings } = loadSettings({ dir });
    expect(settings.telemetry.install_id).toMatch(/^[a-f0-9]{32}$/);
    // Persisted: a re-read sees the same id.
    expect(loadSettings({ dir }).settings.telemetry.install_id).toBe(settings.telemetry.install_id);
  });

  it.each([
    ['too short', 'abc123def456'],
    ['upper case', 'ABC123DEF45600000000000000000000'],
    ['not hex', 'x'.repeat(32)],
    ['free text', 'hello world'],
    ['a number', 12345],
  ])(
    'replaces a %s install_id with a new one and persists it, keeping the other settings',
    async (_label, badId) => {
      await writeFile(
        settingsPath({ dir }),
        JSON.stringify({ update_check: false, telemetry: { usage: false, install_id: badId } }),
        'utf8'
      );
      const { settings } = loadSettings({ dir });
      expect(settings.telemetry.install_id).toMatch(/^[a-f0-9]{32}$/);
      expect(settings.telemetry.install_id).not.toBe(badId);
      expect(settings.telemetry.usage).toBe(false);
      expect(settings.update_check).toBe(false);
      const onDisk = JSON.parse(await readFile(settingsPath({ dir }), 'utf8')) as {
        telemetry: { install_id: string };
      };
      expect(onDisk.telemetry.install_id).toBe(settings.telemetry.install_id);
    }
  );

  it('runs with every optional setting off (no throw) on malformed JSON', async () => {
    // A damaged file must not turn back on something the user had turned off.
    await writeFile(settingsPath({ dir }), '{ not valid json', 'utf8');
    const { settings, created, degraded } = loadSettings({ dir });
    expect(created).toBe(false);
    expect(degraded).toBe(true);
    expect(settings.telemetry.usage).toBe(false);
    expect(settings.telemetry.diagnostics).toBe(false);
    expect(settings.privacy.send_previews_to_llm).toBe(false);
    expect(settings.automation.allow_execute_script).toBe(false);
    expect(settings.automation.allow_adobe_generative_credits).toBe(false);
    expect(settings.update_check).toBe(false);
    expect(settings.telemetry.install_id).toMatch(/^[a-f0-9]{32}$/);
  });

  it('reads a file that starts with a byte-order mark', async () => {
    await writeFile(
      settingsPath({ dir }),
      String.fromCharCode(0xfeff) +
        JSON.stringify({ update_check: false, telemetry: { usage: false } }),
      'utf8'
    );
    const { settings, degraded } = loadSettings({ dir });
    expect(degraded).toBeUndefined();
    expect(settings.update_check).toBe(false);
    expect(settings.telemetry.usage).toBe(false);
    // Previews were not mentioned, so the default stands: the file was read, not locked down.
    expect(settings.privacy.send_previews_to_llm).toBe(true);
  });

  it.each(['false', '[]', '"on"', 'null'])(
    'treats a file that is not an object (%s) as unreadable, and leaves it as it is',
    async (raw) => {
      await writeFile(settingsPath({ dir }), raw, 'utf8');
      const { settings, degraded } = loadSettings({ dir });
      expect(degraded).toBe(true);
      expect(await readFile(settingsPath({ dir }), 'utf8')).toBe(raw);
      expect(settings.telemetry.usage).toBe(false);
      expect(settings.privacy.send_previews_to_llm).toBe(false);
      expect(settings.automation.allow_execute_script).toBe(false);
      expect(settings.automation.allow_adobe_generative_credits).toBe(false);
    }
  );

  it('reads the off switches in a section that is not an object as off', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ telemetry: 'off', privacy: [], automation: 'no' }),
      'utf8'
    );
    const { settings } = loadSettings({ dir });
    expect(settings.telemetry.usage).toBe(false);
    expect(settings.privacy.send_previews_to_llm).toBe(false);
    expect(settings.automation.allow_execute_script).toBe(false);
    expect(settings.automation.allow_adobe_generative_credits).toBe(false);
  });

  it('reads an off switch written as a non-boolean ("false", 0) as off, and a missing one as the default', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({
        telemetry: { usage: 'false' },
        privacy: { send_previews_to_llm: 0 },
        automation: { allow_execute_script: 'false' },
        update_check: 'false',
      }),
      'utf8'
    );
    const { settings, degraded } = loadSettings({ dir });
    expect(degraded).toBeUndefined();
    expect(settings.update_check).toBe(false);
    expect(settings.telemetry.usage).toBe(false);
    expect(settings.privacy.send_previews_to_llm).toBe(false);
    expect(settings.automation.allow_execute_script).toBe(false);
    // Missing: the default stands.
    expect(settings.automation.allow_adobe_generative_credits).toBe(true);
  });

  it('treats an empty file as defaults (mints an id)', async () => {
    await writeFile(settingsPath({ dir }), '   \n', 'utf8');
    const { settings } = loadSettings({ dir });
    expect(settings.telemetry.usage).toBe(true);
    expect(settings.telemetry.diagnostics).toBe(false);
    expect(settings.telemetry.install_id).toMatch(/^[a-f0-9]{32}$/);
  });
});

describe('Feature details setting', () => {
  it('starts on for a new install, with a record of why', () => {
    const { settings, created } = loadSettings({ dir });
    expect(created).toBe(true);
    expect(settings.telemetry.features).toBe(true);
    expect(settings.consent?.features).toMatchObject({
      version: FEATURES_QUESTION.version,
      answer: 'install_default',
      via: 'install',
    });
    expect(featureDetailsEnabled(settings)).toBe(true);
  });

  it('stays absent and off for an existing install that upgrades', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ telemetry: { usage: true, diagnostics: false, install_id: 'f'.repeat(32) } })
    );
    const { settings } = loadSettings({ dir });
    expect(settings.telemetry).not.toHaveProperty('features');
    expect(settings).not.toHaveProperty('consent');
    expect(featureDetailsEnabled(settings)).toBe(false);
  });

  it('does not gain the setting when an older file is saved back', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ telemetry: { usage: true, install_id: 'f'.repeat(32) } })
    );
    saveSettings(loadSettings({ dir }).settings, { dir });
    const reread = JSON.parse(await readFile(settingsPath({ dir }), 'utf8')) as Settings;
    expect(reread.telemetry).not.toHaveProperty('features');
    expect(reread).not.toHaveProperty('consent');
  });

  it('reads as off when the file cannot be read', async () => {
    await writeFile(settingsPath({ dir }), '{ "telemetry": { "features": true, } }');
    const { settings, degraded } = loadSettings({ dir });
    expect(degraded).toBe(true);
    expect(settings.telemetry).not.toHaveProperty('features');
    expect(featureDetailsEnabled(settings)).toBe(false);
  });

  it.each(['yes', 1, null])('ignores a malformed value (%s)', async (features) => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ telemetry: { features, install_id: 'f'.repeat(32) } })
    );
    expect(loadSettings({ dir }).settings.telemetry).not.toHaveProperty('features');
  });

  it('round-trips a stored choice and its record', async () => {
    const { settings } = loadSettings({ dir });
    setFeatureDetails(settings, false, 'elicitation', new Date('2026-11-20T10:00:00Z'));
    saveSettings(settings, { dir });
    const reread = loadSettings({ dir }).settings;
    expect(reread.telemetry.features).toBe(false);
    expect(reread.consent?.features).toEqual({
      version: FEATURES_QUESTION.version,
      answer: 'declined',
      via: 'elicitation',
      date: '2026-11-20',
    });
  });

  it('drops a malformed record, so the question is asked again', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({
        telemetry: { features: true, install_id: 'f'.repeat(32) },
        consent: { features: { version: 'one', answer: 'accepted', via: 'cli', date: 'today' } },
      })
    );
    expect(loadSettings({ dir }).settings).not.toHaveProperty('consent');
  });

  it('is off while usage stats are off, without changing the stored choice', () => {
    const { settings } = loadSettings({ dir });
    settings.telemetry.usage = false;
    expect(featureDetailsEnabled(settings)).toBe(false);
    expect(settings.telemetry.features).toBe(true);
  });

  it('stays off if a first save fails, since the file may just be unreachable', async () => {
    // A file where the settings directory should be: it reads as missing, and can't be written.
    const blocked = join(dir, 'blocked');
    await writeFile(blocked, '');
    const { settings, created, degraded } = loadSettings({ dir: blocked });
    expect(created).toBe(false);
    expect(degraded).toBe(true);
    expect(settings.telemetry).not.toHaveProperty('features');
    expect(settings).not.toHaveProperty('consent');
    expect(featureDetailsEnabled(settings)).toBe(false);
    // An unreachable file may be an existing user's, so nothing they turned off comes back on.
    expect(settings.telemetry.usage).toBe(false);
    expect(settings.privacy.send_previews_to_llm).toBe(false);
    expect(settings.automation.allow_execute_script).toBe(false);
    expect(settings.automation.allow_adobe_generative_credits).toBe(false);
  });

  it('honors a hand-edited setting with no record', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ telemetry: { usage: true, features: true, install_id: 'f'.repeat(32) } })
    );
    expect(featureDetailsEnabled(loadSettings({ dir }).settings)).toBe(true);
  });

  it('is off when the stored answer is to an older version of the question', () => {
    const { settings } = loadSettings({ dir });
    settings.consent = {
      features: {
        version: FEATURES_QUESTION.version - 1,
        answer: 'accepted',
        via: 'elicitation',
        date: '2026-01-01',
      },
    };
    expect(featureDetailsEnabled(settings)).toBe(false);
  });
});

describe('applyDesktopToggles (Claude Desktop manifest toggles)', () => {
  const base = (
    overrides: Partial<Settings> = {},
    usage = true,
    diagnostics = false
  ): Settings => ({
    telemetry: { usage, diagnostics, install_id: 'f'.repeat(32) },
    privacy: { send_previews_to_llm: true },
    automation: { allow_execute_script: true, allow_adobe_generative_credits: true },
    ps_path: null,
    update_check: true,
    editor: 'auto',
    gimp_path: null,
    ...overrides,
  });
  const onDisk = () => loadSettings({ dir }).settings;
  const desktop = (usage: string, diagnostics: string, updateCheck: string) => ({
    EDITMAMEI_TELEMETRY_USAGE: usage,
    EDITMAMEI_TELEMETRY_DIAGNOSTICS: diagnostics,
    EDITMAMEI_UPDATE_CHECK: updateCheck,
  });

  it('returns the same object and writes nothing off Desktop', () => {
    const settings = base();
    expect(applyDesktopToggles(settings, {}, { dir })).toBe(settings);
    expect(existsSync(settingsPath({ dir }))).toBe(false);
  });

  it('treats an unsubstituted ${...} token or junk as no toggle', () => {
    const settings = base();
    expect(
      applyDesktopToggles(
        settings,
        {
          EDITMAMEI_TELEMETRY_USAGE: '${user_config.telemetry_usage}',
          EDITMAMEI_UPDATE_CHECK: 'maybe',
        },
        { dir }
      )
    ).toBe(settings);
    expect(existsSync(settingsPath({ dir }))).toBe(false);
  });

  it('does not mutate its input and keeps install_id and other settings', () => {
    const settings = base();
    const out = applyDesktopToggles(settings, desktop('0', '0', '1'), { dir });
    expect(settings.telemetry.usage).toBe(true);
    expect(settings.desktop_toggles).toBeUndefined();
    expect(out.telemetry.usage).toBe(false);
    expect(out.telemetry.install_id).toBe('f'.repeat(32));
    expect(out.privacy.send_previews_to_llm).toBe(true);
  });

  describe('first launch that sees the toggles', () => {
    it('keeps a CLI opt-out when the toggle is at its on default', () => {
      const out = applyDesktopToggles(base({}, false), desktop('true', 'false', 'true'), { dir });
      expect(out.telemetry.usage).toBe(false);
      expect(onDisk().telemetry.usage).toBe(false);
    });

    it('keeps an update-check opt-out when the toggle is at its on default', () => {
      const out = applyDesktopToggles(
        base({ update_check: false }),
        desktop('true', 'false', 'true'),
        { dir }
      );
      expect(out.update_check).toBe(false);
      expect(onDisk().update_check).toBe(false);
    });

    it('honors a toggle already switched off', () => {
      const out = applyDesktopToggles(base(), desktop('false', 'false', 'false'), { dir });
      expect(out.telemetry.usage).toBe(false);
      expect(out.update_check).toBe(false);
      expect(onDisk().telemetry.usage).toBe(false);
    });

    it('honors a diagnostics opt-in already switched on', () => {
      const out = applyDesktopToggles(base(), desktop('true', 'true', 'true'), { dir });
      expect(out.telemetry.diagnostics).toBe(true);
      expect(onDisk().telemetry.diagnostics).toBe(true);
    });

    it('does not send diagnostics from Desktop on a file opt-in while the toggle is off', () => {
      const out = applyDesktopToggles(base({}, true, true), desktop('true', 'false', 'true'), {
        dir,
      });
      expect(out.telemetry.diagnostics).toBe(false);
      expect(onDisk().telemetry.diagnostics).toBe(true);
    });

    it('records what it saw', () => {
      applyDesktopToggles(base(), desktop('true', 'false', 'true'), { dir });
      expect(onDisk().desktop_toggles).toEqual({
        usage: true,
        diagnostics: false,
        update_check: true,
      });
    });
  });

  describe('later launches', () => {
    const seen = { usage: true, diagnostics: false, update_check: true };

    it('keeps a CLI opt-out made after the toggle was seen', () => {
      saveSettings(base({ desktop_toggles: seen }, false), { dir });
      const out = applyDesktopToggles(onDisk(), desktop('true', 'false', 'true'), { dir });
      expect(out.telemetry.usage).toBe(false);
      expect(onDisk().telemetry.usage).toBe(false);
    });

    it('keeps a diagnostics withdrawal made in the CLI while the toggle stays on', () => {
      saveSettings(base({ desktop_toggles: { ...seen, diagnostics: true } }), { dir });
      const out = applyDesktopToggles(onDisk(), desktop('true', 'true', 'true'), { dir });
      expect(out.telemetry.diagnostics).toBe(false);
    });

    it('applies and saves a toggle moved off', () => {
      saveSettings(base({ desktop_toggles: seen }), { dir });
      const out = applyDesktopToggles(onDisk(), desktop('false', 'false', 'true'), { dir });
      expect(out.telemetry.usage).toBe(false);
      expect(onDisk().telemetry.usage).toBe(false);
      expect(onDisk().desktop_toggles?.usage).toBe(false);
    });

    it('applies and saves a toggle moved back on', () => {
      saveSettings(base({ desktop_toggles: { ...seen, usage: false } }, false), { dir });
      const out = applyDesktopToggles(onDisk(), desktop('true', 'false', 'true'), { dir });
      expect(out.telemetry.usage).toBe(true);
      expect(onDisk().telemetry.usage).toBe(true);
    });

    it('keeps sending off while the toggle is off, even after the file says on', () => {
      saveSettings(base({ desktop_toggles: { ...seen, usage: false } }, true), { dir });
      const out = applyDesktopToggles(onDisk(), desktop('false', 'false', 'true'), { dir });
      expect(out.telemetry.usage).toBe(false);
      expect(onDisk().telemetry.usage).toBe(true);
    });

    it('writes nothing when nothing changed', async () => {
      saveSettings(base({ desktop_toggles: seen }), { dir });
      const marked = (await readFile(settingsPath({ dir }), 'utf8')) + '\n';
      await writeFile(settingsPath({ dir }), marked);
      applyDesktopToggles(onDisk(), desktop('true', 'false', 'true'), { dir });
      expect(await readFile(settingsPath({ dir }), 'utf8')).toBe(marked);
    });
  });

  it('never overwrites a settings file it could not read', async () => {
    saveSettings(base({}, false), { dir });
    const malformed = '{ "telemetry": { "usage": false, } }';
    await writeFile(settingsPath({ dir }), malformed);
    const { settings, degraded } = loadSettings({ dir });
    expect(degraded).toBe(true);
    const out = applyDesktopToggles(settings, desktop('false', 'false', 'true'), {
      dir,
      persist: false,
    });
    expect(out.telemetry.usage).toBe(false);
    expect(await readFile(settingsPath({ dir }), 'utf8')).toBe(malformed);
  });

  it('does not flag a readable file as degraded', () => {
    saveSettings(base(), { dir });
    expect(loadSettings({ dir }).degraded).toBeUndefined();
  });

  it('keeps the seen value of a toggle missing from this launch', () => {
    saveSettings(
      base({ desktop_toggles: { usage: true, diagnostics: true, update_check: true } }, true, true),
      { dir }
    );
    const out = applyDesktopToggles(onDisk(), { EDITMAMEI_TELEMETRY_USAGE: 'false' }, { dir });
    expect(out.telemetry.usage).toBe(false);
    expect(out.telemetry.diagnostics).toBe(true);
    expect(out.update_check).toBe(true);
    expect(onDisk().desktop_toggles).toEqual({
      usage: false,
      diagnostics: true,
      update_check: true,
    });
  });

  it('tracks each toggle separately on later launches', () => {
    saveSettings(
      base({ desktop_toggles: { usage: true, diagnostics: false, update_check: true } }),
      { dir }
    );
    const moved = applyDesktopToggles(onDisk(), desktop('true', 'true', 'false'), { dir });
    expect(moved.telemetry.usage).toBe(true);
    expect(moved.telemetry.diagnostics).toBe(true);
    expect(moved.update_check).toBe(false);
    expect(onDisk().telemetry.diagnostics).toBe(true);
    expect(onDisk().update_check).toBe(false);
    const movedBack = applyDesktopToggles(onDisk(), desktop('true', 'false', 'true'), { dir });
    expect(movedBack.telemetry.diagnostics).toBe(false);
    expect(movedBack.update_check).toBe(true);
    expect(onDisk().telemetry.diagnostics).toBe(false);
    expect(onDisk().update_check).toBe(true);
  });

  it('still honors the result for this launch when the save fails', async () => {
    const blocked = join(dir, 'not-a-dir');
    await writeFile(blocked, '');
    const out = applyDesktopToggles(base(), desktop('false', 'false', 'true'), { dir: blocked });
    expect(out.telemetry.usage).toBe(false);
  });

  it('survives a settings round trip and ignores a malformed record', async () => {
    saveSettings(base({ desktop_toggles: { usage: true } }), { dir });
    expect(onDisk().desktop_toggles).toEqual({ usage: true });
    const raw = JSON.parse(await readFile(settingsPath({ dir }), 'utf8'));
    raw.desktop_toggles = { usage: 'yes', diagnostics: 1 };
    await writeFile(settingsPath({ dir }), JSON.stringify(raw));
    expect(onDisk().desktop_toggles).toBeUndefined();
  });
});

describe('applyEditorEnvOverride (Claude Desktop manifest toggle)', () => {
  const base: Settings = {
    telemetry: { usage: true, diagnostics: false, install_id: 'z'.repeat(32) },
    privacy: { send_previews_to_llm: true },
    automation: { allow_execute_script: true, allow_adobe_generative_credits: true },
    ps_path: null,
    update_check: true,
    editor: 'auto',
    gimp_path: null,
  };

  it('returns the same object when EDITMAMEI_EDITOR is unset', () => {
    expect(applyEditorEnvOverride(base, {})).toBe(base);
  });

  it('overrides the pin on a recognized value, non-mutating', () => {
    expect(applyEditorEnvOverride(base, { EDITMAMEI_EDITOR: 'photocraft' }).editor).toBe(
      'photocraft'
    );
    const out = applyEditorEnvOverride(base, { EDITMAMEI_EDITOR: 'gimp' });
    expect(out.editor).toBe('gimp');
    expect(base.editor).toBe('auto'); // original untouched
  });

  it('is case-insensitive and trims whitespace', () => {
    expect(applyEditorEnvOverride(base, { EDITMAMEI_EDITOR: ' Photoshop ' }).editor).toBe(
      'photoshop'
    );
  });

  it('treats an unrecognized value as no override (file value stands)', () => {
    expect(applyEditorEnvOverride(base, { EDITMAMEI_EDITOR: 'nonsense' })).toBe(base);
  });
});

describe('automation.allow_execute_script', () => {
  it('defaults to true on first run', () => {
    expect(loadSettings({ dir }).settings.automation.allow_execute_script).toBe(true);
  });

  it('survives a load/save round trip when false', () => {
    const { settings } = loadSettings({ dir });
    settings.automation.allow_execute_script = false;
    saveSettings(settings, { dir });
    expect(loadSettings({ dir }).settings.automation.allow_execute_script).toBe(false);
  });

  it('reads a non-boolean as off, never as the on default', async () => {
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ automation: { allow_execute_script: 'no' } }),
      'utf8'
    );
    expect(loadSettings({ dir }).settings.automation.allow_execute_script).toBe(false);
  });
});

describe('automation.allow_adobe_generative_credits', () => {
  const allowed = (s: Settings) => s.automation.allow_adobe_generative_credits;
  const desktopToggle = (value: string) => ({ EDITMAMEI_ADOBE_GENERATIVE_CREDITS: value });

  it('is on for a new install, and for a file from before the setting existed', async () => {
    expect(allowed(loadSettings({ dir }).settings)).toBe(true);
    await writeFile(settingsPath({ dir }), JSON.stringify({ automation: {} }), 'utf8');
    expect(allowed(loadSettings({ dir }).settings)).toBe(true);
  });

  it('survives a load/save round trip when off', () => {
    const { settings } = loadSettings({ dir });
    settings.automation.allow_adobe_generative_credits = false;
    saveSettings(settings, { dir });
    expect(allowed(loadSettings({ dir }).settings)).toBe(false);
  });

  it('Desktop: a toggle off at first sight turns it off, and is stored', () => {
    const out = applyDesktopToggles(loadSettings({ dir }).settings, desktopToggle('false'), {
      dir,
    });
    expect(allowed(out)).toBe(false);
    expect(allowed(loadSettings({ dir }).settings)).toBe(false);
  });

  it('Desktop: the toggle at its on default keeps a CLI opt-out', () => {
    const { settings } = loadSettings({ dir });
    settings.automation.allow_adobe_generative_credits = false;
    saveSettings(settings, { dir });
    const out = applyDesktopToggles(loadSettings({ dir }).settings, desktopToggle('true'), { dir });
    expect(allowed(out)).toBe(false);
  });

  it('Desktop: moving the toggle back on turns it on', () => {
    applyDesktopToggles(loadSettings({ dir }).settings, desktopToggle('false'), { dir });
    const out = applyDesktopToggles(loadSettings({ dir }).settings, desktopToggle('true'), { dir });
    expect(allowed(out)).toBe(true);
    expect(allowed(loadSettings({ dir }).settings)).toBe(true);
  });
});

describe('saveSettings', () => {
  it('round-trips and leaves no tmp file behind', async () => {
    const s: Settings = {
      telemetry: { usage: false, diagnostics: true, install_id: mintInstallId() },
      privacy: { send_previews_to_llm: false },
      automation: { allow_execute_script: true, allow_adobe_generative_credits: true },
      ps_path: '/Applications/Adobe Photoshop 2026/Photoshop.app',
      update_check: false,
      editor: 'auto',
      gimp_path: null,
    };
    saveSettings(s, { dir });
    const raw = JSON.parse(await readFile(settingsPath({ dir }), 'utf8')) as Settings;
    expect(raw).toEqual(s);
    expect(existsSync(join(dir, `.settings.${process.pid}.tmp`))).toBe(false);
  });
});

describe('offline mode', () => {
  const ID = 'a'.repeat(32);
  const write = (body: unknown) => writeFile(settingsPath({ dir }), JSON.stringify(body));

  it('keeps usage, feature details, diagnostics and the update check off, whatever the file says', async () => {
    await write({
      offline: true,
      telemetry: { usage: true, diagnostics: true, features: true, install_id: ID },
      update_check: true,
    });
    const { settings } = loadSettings({ dir });
    expect(isOffline(settings)).toBe(true);
    expect(settings.telemetry).toMatchObject({ usage: false, diagnostics: false, features: false });
    expect(settings.update_check).toBe(false);
    expect(featureDetailsEnabled(settings)).toBe(false);
    // Other settings are left alone.
    expect(settings.privacy.send_previews_to_llm).toBe(true);
    expect(settings.telemetry.install_id).toBe(ID);
  });

  it('reads any value but false as on, and a missing or false one as off', async () => {
    for (const value of ['yes', 1, null, 'true']) {
      await write({ offline: value, telemetry: { usage: true, install_id: ID } });
      expect(isOffline(loadSettings({ dir }).settings)).toBe(true);
    }
    // Saved back as true, never dropped.
    await write({ offline: 'yes', telemetry: { usage: true, install_id: ID } });
    saveSettings(loadSettings({ dir }).settings, { dir });
    expect((JSON.parse(await readFile(settingsPath({ dir }), 'utf8')) as Settings).offline).toBe(
      true
    );
    for (const body of [{ offline: false }, {}]) {
      await write({ ...body, telemetry: { usage: true, install_id: ID } });
      const { settings } = loadSettings({ dir });
      expect(isOffline(settings)).toBe(false);
      expect(settings.telemetry.usage).toBe(true);
    }
  });

  it('survives a save, and turning it off leaves the settings it covered off', () => {
    const { settings } = loadSettings({ dir });
    setOffline(settings, true);
    saveSettings(settings, { dir });
    const again = loadSettings({ dir }).settings;
    expect(isOffline(again)).toBe(true);
    setOffline(again, false);
    saveSettings(again, { dir });
    const after = loadSettings({ dir }).settings;
    expect(isOffline(after)).toBe(false);
    expect('offline' in after).toBe(false);
    expect(after.telemetry.usage).toBe(false);
    expect(after.update_check).toBe(false);
  });

  it('wins over the Claude Desktop extension toggles, and never stores them as on', async () => {
    await write({
      offline: true,
      telemetry: { usage: false, install_id: ID },
      update_check: false,
    });
    const loaded = loadSettings({ dir }).settings;
    const env = {
      EDITMAMEI_TELEMETRY_USAGE: 'true',
      EDITMAMEI_TELEMETRY_DIAGNOSTICS: 'true',
      EDITMAMEI_TELEMETRY_FEATURES: 'true',
      EDITMAMEI_UPDATE_CHECK: 'true',
    };
    // Seen as off last launch, so these read as moved to on.
    loaded.desktop_toggles = {
      usage: false,
      diagnostics: false,
      features: false,
      update_check: false,
    };
    const effective = applyDesktopToggles(loaded, env, { dir });
    expect(effective.telemetry).toMatchObject({
      usage: false,
      diagnostics: false,
      features: false,
    });
    expect(effective.update_check).toBe(false);
    const raw = JSON.parse(await readFile(settingsPath({ dir }), 'utf8')) as Settings;
    expect(raw.offline).toBe(true);
    expect(raw.telemetry.usage).toBe(false);
    expect(raw.telemetry.diagnostics).toBe(false);
    expect(raw.update_check).toBe(false);
  });
});

describe('team', () => {
  it('is empty by default, survives a save, and is read live', async () => {
    const { settings } = loadSettings({ dir });
    expect(settings.team).toEqual({});
    saveSettings({ ...settings, team: { strength: 'strong' } }, { dir });
    expect(loadSettings({ dir }).settings.team).toEqual({ strength: 'strong' });
    await writeFile(
      settingsPath({ dir }),
      JSON.stringify({ team: { strength: 'light', fonts: 4 } })
    );
    expect(readTeam({ dir })).toEqual({ strength: 'light' });
    await writeFile(settingsPath({ dir }), '{not json');
    expect(readTeam({ dir })).toEqual({});
  });
});

describe('default_editor', () => {
  it('is absent by default, kept when valid and dropped when not', async () => {
    expect(loadSettings({ dir }).settings.default_editor).toBeUndefined();
    const { settings } = loadSettings({ dir });
    saveSettings({ ...settings, default_editor: 'photocraft' }, { dir });
    expect(loadSettings({ dir }).settings.default_editor).toBe('photocraft');
    await writeFile(settingsPath({ dir }), JSON.stringify({ default_editor: 'lightroom' }));
    expect(loadSettings({ dir }).settings.default_editor).toBeUndefined();
  });

  it('readDefaultEditor reads the file live without touching it', async () => {
    expect(readDefaultEditor({ dir })).toBeUndefined();
    expect(existsSync(settingsPath({ dir }))).toBe(false);
    await writeFile(settingsPath({ dir }), JSON.stringify({ default_editor: 'gimp' }));
    expect(readDefaultEditor({ dir })).toBe('gimp');
    await writeFile(settingsPath({ dir }), JSON.stringify({ default_editor: 'gimp2' }));
    expect(readDefaultEditor({ dir })).toBeUndefined();
    await writeFile(settingsPath({ dir }), '{not json');
    expect(readDefaultEditor({ dir })).toBeUndefined();
  });
});

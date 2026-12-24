import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const bundle = JSON.parse(read('../src-tauri/tauri.conf.json')).bundle;
const about = read('../src/lib/settings/About.svelte');
const upgrade = read('../src-tauri/src/upgrade.rs');

describe('publisher details', () => {
  it('are set in the bundle, which writes them into the installer and the app files', () => {
    expect(bundle.publisher).toBe('Editmamei');
    expect(bundle.copyright).toMatch(/^© \d{4} Editmamei$/);
    expect(bundle.homepage).toBe('https://editmamei.com');
    expect(bundle.category).toBe('GraphicsAndDesign');
    expect(bundle.shortDescription).toBeTruthy();
  });

  it('give the installer and the uninstaller the app icon, not the NSIS default', () => {
    expect(bundle.windows.nsis.installerIcon).toBe('icons/icon.ico');
    expect(bundle.windows.nsis.uninstallerIcon).toBe('icons/icon.ico');
    expect(bundle.icon).toContain('icons/icon.ico');
  });

  it('ship the license of the fonts the interface is set in, which the web build leaves out', () => {
    const [source] = Object.entries(bundle.resources).find(([, to]) => to === 'licenses/interface-fonts-OFL.txt') ?? [];
    const license = read(`../src-tauri/${source}`);
    expect(license).toContain('Reserved Font Name "Editmamei Wink"');
    expect(license).toContain('The Bricolage Grotesque Project Authors');
    expect(license).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });

  it('match what Settings, Updates and about shows', () => {
    expect(about).toContain(`data-testid="app-publisher">${bundle.publisher}<`);
    expect(about).toContain(`data-testid="app-copyright">${bundle.copyright}<`);
    expect(upgrade).toContain(`pub const WEBSITE_URL: &str = "${bundle.homepage}";`);
  });
});

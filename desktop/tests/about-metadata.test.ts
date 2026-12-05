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

  it('match what Settings, Updates and about shows', () => {
    expect(about).toContain(`data-testid="app-publisher">${bundle.publisher}<`);
    expect(about).toContain(`data-testid="app-copyright">${bundle.copyright}<`);
    expect(upgrade).toContain(`pub const WEBSITE_URL: &str = "${bundle.homepage}";`);
  });
});

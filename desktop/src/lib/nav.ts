export type ScreenId = 'home' | 'chat' | 'mindsets' | 'connect' | 'remote' | 'account' | 'settings';

/** The sidebar's tabs. Account and Settings are not among them: they sit at the foot of the sidebar with the plan badge. */
export const screens: { id: Exclude<ScreenId, 'account' | 'settings'>; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'chat', label: 'Chat' },
  { id: 'mindsets', label: 'Mindsets' },
  { id: 'connect', label: 'Cloud photos' }
];

/** Shown only by a version that has it (remote-state.svelte.ts). */
export const remoteScreen: (typeof screens)[number] = { id: 'remote', label: 'Remote control' };

export type SettingsSection = 'apps' | 'plan' | 'models' | 'general' | 'about';

/** The sections of Settings, in the order of its in-page menu. */
export const settingsSections: { id: SettingsSection; label: string }[] = [
  { id: 'apps', label: 'AI apps' },
  { id: 'plan', label: 'Plan and license' },
  { id: 'models', label: 'AI providers' },
  { id: 'general', label: 'General' },
  { id: 'about', label: 'Updates and about' }
];

export const isSettingsSection = (s: string): s is SettingsSection => settingsSections.some((x) => x.id === s);

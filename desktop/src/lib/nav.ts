export type ScreenId = 'home' | 'setup' | 'license' | 'settings' | 'mindsets' | 'chat';

export const screens: { id: ScreenId; label: string; placeholder: boolean; blurb: string }[] = [
  { id: 'home', label: 'Home', placeholder: false, blurb: '' },
  { id: 'setup', label: 'Setup', placeholder: false, blurb: 'Connect Editmamei to your AI apps.' },
  { id: 'license', label: 'License', placeholder: false, blurb: 'Your edition and license.' },
  { id: 'settings', label: 'Settings', placeholder: false, blurb: 'App preferences and updates.' },
  { id: 'mindsets', label: 'Mindsets', placeholder: false, blurb: 'Editing styles that follow you.' },
  { id: 'chat', label: 'Chat', placeholder: false, blurb: 'Talk to your photos.' }
];

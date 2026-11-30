export type ScreenId = 'home' | 'setup' | 'license' | 'settings' | 'mindsets' | 'chat' | 'connect' | 'account';

export const screens: { id: ScreenId; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'setup', label: 'Setup' },
  { id: 'license', label: 'License' },
  { id: 'settings', label: 'Settings' },
  { id: 'mindsets', label: 'Mindsets' },
  { id: 'chat', label: 'Chat' },
  { id: 'connect', label: 'From Editmamei Connect' },
  { id: 'account', label: 'Account' }
];

// What is Pro on Desktop, and how the app shows it. Pure, so it is unit tested.
import type { Edition } from './edition';

/** The Pro features, as the Plan and license page lists them. Linking Editmamei Connect, opening its photos and the chat are Free. */
export const PRO_ADDS: { id: string; title: string; text: string }[] = [
  { id: 'mindsets', title: 'Mindsets', text: 'Plan an edit with a mindset, edit a whole set of photos, and build your own.' },
  { id: 'markup', title: 'Mark up', text: 'Draw on a photo to point at what to change.' },
  { id: 'layouts', title: 'Layouts', text: 'Compose a page or a post from your photos.' }
];

export interface Suggestion {
  text: string;
  /** Needs Pro. */
  pro: boolean;
}

/** The chat's starting suggestions. The ones that need Pro stay in the list for a Free user, marked, and lead to the upgrade card. */
export function chatSuggestions(editor: string): Suggestion[] {
  return [
    { text: `Is ${editor} connected?`, pro: false },
    { text: 'Brighten my photo a little, without changing the pixels', pro: false },
    { text: 'Plan an edit with a mindset', pro: true },
    { text: 'Let me mark up a part of my photo', pro: true }
  ];
}

/** What clicking a suggestion does: Free users get the upgrade card for a Pro one, anything else fills the message box. */
export function suggestionAction(s: Suggestion, edition: Edition): 'fill' | 'upgrade' {
  return s.pro && edition === 'free' ? 'upgrade' : 'fill';
}

/** The plan badge at the foot of the sidebar. */
export function planBadge(edition: Edition, checking: boolean): { text: string; upgrade: boolean } {
  if (checking) return { text: 'Checking plan', upgrade: false };
  return edition === 'pro' ? { text: 'Pro', upgrade: false } : { text: 'Free', upgrade: true };
}

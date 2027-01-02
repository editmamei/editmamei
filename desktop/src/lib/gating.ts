// What is Pro on Desktop, and how the app shows it. Pure, so it is unit tested.
import type { Edition } from './edition';
import { HIDDEN_FOR_APP_PLANNING } from './chat/preplan';
import { PRO_MARKERS } from './tool-names';

/** The Pro features, as the Plan and license page lists them. Signing in, the cloud photos and the chat are Free. */
export const PRO_ADDS: { id: string; title: string; text: string }[] = [
  { id: 'mindsets', title: 'Mindsets', text: 'Plan an edit with a mindset, edit a whole set of photos, and build your own.' },
  { id: 'layouts', title: 'Layouts', text: 'Compose a page or a post from your photos.' },
  { id: 'remote', title: 'Remote control', text: 'Edit the photos on this computer from your phone. On Windows and Mac, with Photoshop or PhotoCraft. Sign in under Account with the email you bought Pro with, and it appears on the left.' }
];

/**
 * The tools whose every use needs Pro: the verbs the engine lists on either plan, and the Pro module's own, which it also
 * lists for a license that has run out. Each refuses the call on Free.
 */
const PRO_TOOLS: ReadonlySet<string> = new Set([...HIDDEN_FOR_APP_PLANNING, 'edit_set', 'warp_layer', ...PRO_MARKERS]);

/** The tools the chat offers a model on this plan. A model that sees a tool it can't use spends a turn finding out. */
export function toolsOnPlan<T extends { name: string }>(tools: T[], edition: Edition): T[] {
  return edition === 'pro' ? tools : tools.filter((t) => !PRO_TOOLS.has(t.name));
}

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
    { text: 'Make a poster with a quote', pro: true }
  ];
}

/** What clicking a suggestion does: Free users get the upgrade card for a Pro one, anything else fills the message box. */
export function suggestionAction(s: Suggestion, edition: Edition): 'fill' | 'upgrade' {
  return s.pro && edition === 'free' ? 'upgrade' : 'fill';
}

/**
 * The plan badge at the foot of the sidebar. It says what is on here, so a plan whose Pro is not on yet is not named. `plan`:
 * what the account calls it. `notLoaded`: Pro is on, and the engine does not have its tools.
 */
export function planBadge(edition: Edition, checking: boolean, plan: string | null, notLoaded = false): { text: string; upgrade: boolean } {
  if (checking) return { text: 'Checking plan', upgrade: false };
  if (notLoaded) return { text: 'Pro did not load', upgrade: false };
  return edition === 'pro' ? { text: plan ?? 'Pro', upgrade: false } : { text: 'Free', upgrade: true };
}

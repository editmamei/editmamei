// What the app says about Pro that comes with the sign-in. Pure, so it is unit tested; the store is pro.svelte.ts.

/** How asking the account for Pro ended, as Rust says it (`Found` in pro.rs). */
export type ProFound = 'on' | 'already' | 'none' | 'full' | 'failed' | 'unchecked' | 'signed_out' | 'stopped' | 'waits';
/** What signing out did to Pro that came from the account (`Left` in pro.rs). */
export type ProLeft = 'off' | 'off_here_only' | 'still_on';

const FOUND: Record<ProFound, string> = {
  on: '',
  already: '',
  none: 'No Pro plan was found under the email of your Editmamei account. If you bought it with another email, paste your license key under Settings, Plan and license.',
  full: 'You have Pro, but it is already in use on two computers. On one of them, open Settings, Plan and license and choose Deactivate this computer, or remove one in your account portal (the Manage link in your purchase email). Then turn it on here.',
  failed: 'You have Pro, but it could not be turned on just now. Check your internet connection, then try again.',
  unchecked: 'Your account could not be checked for Pro just now. Try again in a minute.',
  signed_out: '',
  stopped: '',
  waits:
    'Editmamei does not turn Pro on by itself here, because this computer was deactivated or turning Pro on did not work last time. If you have Pro, turn it on below.'
};

/** An answer this version does not know was no check. */
export const heardFound = (v: unknown): ProFound => (typeof v === 'string' && Object.hasOwn(FOUND, v) ? (v as ProFound) : 'unchecked');

/** What to tell the person, or '' when there is nothing to add. */
export const foundSentence = (found: ProFound | null): string => (found ? FOUND[found] : '');

/** Why Pro is on and the engine does not have its tools: it has to start again, they are not here, or it does not run. */
export type ProMissing = 'restart' | 'download' | 'engine';
const MISSING: Record<ProMissing, string> = {
  restart: 'Editmamei Pro is on. The engine loads its tools when it restarts.',
  download: 'Editmamei Pro did not load. Its tools may still be downloading. If this stays, check your internet connection, then try again.',
  engine: 'Editmamei Pro did not load, because the engine is not running.'
};
export const missingSentence = (missing: ProMissing): string => MISSING[missing];

const LEFT: Record<ProLeft, string> = {
  off: 'You are signed out. Pro is off on this computer, and another computer can use its place.',
  off_here_only:
    'You are signed out and Pro is off here, but the license service could not be reached, so this computer may still count as one of your two.',
  still_on: 'You are signed out, but Pro could not be turned off. Open Settings, Plan and license and choose Deactivate this computer.'
};
export const leftSentence = (left: ProLeft): string => LEFT[left] ?? '';

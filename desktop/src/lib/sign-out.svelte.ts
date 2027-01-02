// The question before signing out, for the Account page: what goes with the sign-in, and whether this computer leaves the
// account too.
import { account } from './account.svelte';
import { connectLinkState as link } from './connect-state.svelte';
import { edition } from './edition.svelte';
import { pro } from './pro.svelte';
import { remote } from './remote-state.svelte';
import { signOut } from './sign-in';

export class SigningOut {
  computerToo = $state(true);
  /** Why the last try did not work, and the sign-in (`account.era`) it was for. */
  private failed = $state.raw({ era: 0, why: '' });
  /** Whether someone was signed in when it was asked, and the sign-in it was asked for. */
  private asked = $state.raw<{ linked: boolean; era: number } | null>(null);

  /** A sign-in that began or ended since was not what the question was about, also when it is another person's. */
  get asking(): boolean {
    return this.asked !== null && this.asked.linked === link.linked && this.asked.era === account.era;
  }

  /** Why the last try did not work. It says nothing to whoever signed in since. */
  get problem(): string {
    return this.failed.era === account.era ? this.failed.why : '';
  }
  set problem(why: string) {
    this.failed = { era: account.era, why };
  }

  /** The engine has the Pro tools that go with the sign-in, so signing out restarts it. */
  get restarts(): boolean {
    return pro.fromAccount && edition.toolsLoaded;
  }

  get busy(): boolean {
    return link.unlinking || link.linking;
  }

  /** Signs out, or asks first when more than the sign-in goes. */
  async start(): Promise<void> {
    if (this.busy) return;
    this.problem = '';
    if (!remote.status) await remote.refresh();
    if (this.busy || this.asking) return;
    if (remote.status && !pro.fromAccount && !remote.toForget) return this.leave(false, false);
    this.computerToo = true;
    this.asked = { linked: link.linked, era: account.era };
  }

  cancel(): void {
    this.asked = null;
  }

  async confirm(): Promise<void> {
    if (!this.asking || this.busy) return;
    this.asked = null;
    await this.leave(this.restarts, remote.toForget && this.computerToo);
  }

  private async leave(warned: boolean, computerToo: boolean): Promise<void> {
    this.problem = await signOut(warned, computerToo);
  }
}

export const signingOut = new SigningOut();

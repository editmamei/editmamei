// The question before signing out, for the Account page: what goes with the sign-in, and whether this computer leaves the
// account too.
import { connectLinkState as link } from './connect-state.svelte';
import { edition } from './edition.svelte';
import { pro } from './pro.svelte';
import { remote } from './remote-state.svelte';
import { signOut } from './sign-in';

export class SigningOut {
  computerToo = $state(true);
  /** Why the last try did not work. */
  problem = $state('');
  /** Whether someone was signed in when it was asked. */
  private asked = $state<boolean | null>(null);

  /** A sign-in that began or ended since was not what the question was about. */
  get asking(): boolean {
    return this.asked !== null && this.asked === link.linked;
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
    if (remote.status && !pro.fromAccount && !remote.inAccount) return this.leave(false, false);
    this.computerToo = true;
    this.asked = link.linked;
  }

  cancel(): void {
    this.asked = null;
  }

  async confirm(): Promise<void> {
    if (!this.asking || this.busy) return;
    this.asked = null;
    await this.leave(this.restarts, remote.inAccount && this.computerToo);
  }

  private async leave(warned: boolean, computerToo: boolean): Promise<void> {
    this.problem = await signOut(warned, computerToo);
  }
}

export const signingOut = new SigningOut();

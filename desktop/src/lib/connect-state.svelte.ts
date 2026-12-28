import { errorText } from './errors';
import { connectLink, connectLinkCancel, connectStatus, connectUnlink, type ConnectStatus } from './connect';

const sentence = errorText;

/** The sign-in to the Editmamei account, for every screen that shows or needs it. Holds no secret. */
class ConnectLink {
  status = $state<ConnectStatus | null>(null);
  /** A sign-in is open in the browser. */
  linking = $state(false);
  error = $state('');
  /** Signing out is in progress. */
  unlinking = $state(false);

  get linked(): boolean {
    return this.status?.linked === true;
  }

  async refresh(): Promise<void> {
    try {
      this.status = await connectStatus();
      this.error = '';
    } catch (e) {
      this.error = sentence(e);
    }
  }

  /** Signs in through the browser; true once it is done. */
  async link(): Promise<boolean> {
    // One is open already: it goes on, with its Cancel. A sign-out under way would end the new one.
    if (this.linking || this.unlinking) return false;
    this.error = '';
    this.linking = true;
    try {
      this.status = await connectLink();
      return this.linked;
    } catch (e) {
      this.error = sentence(e);
      return false;
    } finally {
      this.linking = false;
    }
  }

  /** Stops the sign-in that is waiting for the browser. */
  async cancel(): Promise<void> {
    await connectLinkCancel().catch(() => {});
  }

  async unlink(): Promise<void> {
    this.error = '';
    this.unlinking = true;
    try {
      this.status = await connectUnlink();
    } catch (e) {
      this.error = sentence(e);
    } finally {
      this.unlinking = false;
    }
  }

  /** A call came back with an error: re-read the sign-in, which shows the prompt again if it ended. */
  async noteFailure(): Promise<void> {
    await this.refresh();
  }
}

export const connectLinkState = new ConnectLink();

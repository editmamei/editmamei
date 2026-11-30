import { connectLink, connectLinkCancel, connectStatus, connectUnlink, type ConnectStatus } from './connect';

const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The Editmamei Connect link, shared by the Account and "From Editmamei Connect" screens. Holds no secret. */
class ConnectLink {
  status = $state<ConnectStatus | null>(null);
  /** A sign-in is open in the browser. */
  linking = $state(false);
  error = $state('');
  /** An unlink is in progress. */
  unlinking = $state(false);

  async refresh(): Promise<void> {
    try {
      this.status = await connectStatus();
      this.error = '';
    } catch (e) {
      this.error = sentence(e);
    }
  }

  async link(): Promise<void> {
    this.error = '';
    this.linking = true;
    try {
      this.status = await connectLink();
    } catch (e) {
      this.error = sentence(e);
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

  /** A call came back with an error: re-read the link, which shows the prompt again if the sign-in ended. */
  async noteFailure(): Promise<void> {
    await this.refresh();
  }
}

export const connectLinkState = new ConnectLink();

import { errorCode, errorText } from './errors';
import { listenHere } from './window-events';
import {
  folderAnswer,
  folderAtLogin,
  remoteCall,
  remoteRemoveFolder,
  remoteSetAllow,
  remoteSetAtLogin,
  type FolderQuestion,
  type RemoteAllow,
  type RemoteCommand,
  type RemoteStatus
} from './remote';

/** Remote control, shared by its page and the sidebar. Rust sends the whole status at every change. */
class Remote {
  status = $state<RemoteStatus | null>(null);
  error = $state('');
  /** The command in progress. */
  busy = $state<string>('');

  /** Whether the page is there at all. */
  get available(): boolean {
    return this.status?.available ?? false;
  }

  /** Reads the status once and follows it. Returns how to stop. */
  start(): () => void {
    const off = listenHere<RemoteStatus>('remote://status', (e) => (this.status = e.payload));
    void remoteCall('remote_status')
      .then((s) => (this.status = s))
      .catch(() => {});
    return () => void off.then((f) => f());
  }

  private async run(name: string, f: () => Promise<RemoteStatus>): Promise<void> {
    this.error = '';
    this.busy = name;
    try {
      this.status = await f();
    } catch (e) {
      // Turned off while it was starting: that is what the person asked for.
      if (errorCode(e) !== 'cancelled') this.error = errorText(e);
    } finally {
      if (this.busy === name) this.busy = '';
    }
  }

  call = (command: RemoteCommand) => this.run(command, () => remoteCall(command));
  removeFolder = (path: string) => this.run('remote_remove_folder', () => remoteRemoveFolder(path));
  setAllow = (allow: RemoteAllow) => this.run('remote_set_allow', () => remoteSetAllow(allow));
  setAtLogin = (on: boolean) => this.run('remote_set_at_login', () => remoteSetAtLogin(on));
  answerFolder = (yes: boolean, q: FolderQuestion) => this.run('remote_folder_answer', () => folderAnswer(yes, q));
  setFolderAtLogin = (on: boolean) => this.run('remote_folder_at_login', () => folderAtLogin(on));
}

export const remote = new Remote();

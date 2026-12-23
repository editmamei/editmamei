/**
 * Whose the documents open in Photoshop are, in an engine that serves calls from another device. Photoshop is the
 * person's own, so documents may be open there that have nothing to do with Remote control.
 *
 * `EDITMAMEI_REMOTE_DOCUMENTS` switches it on: `all` when the person lets AI apps work on what they have open, `own` when
 * only photos opened through Remote control may be reached. `EDITMAMEI_REMOTE_OPENED` names those opened by an engine
 * before this one, in the Photoshop that `EDITMAMEI_REMOTE_RUN` tells. They are read once, at start.
 */
export class RemoteDocuments {
  private readonly opened: Set<number>;
  /** Whether Photoshop is there, and which processes of it run. Asking what is open must not be what starts it. */
  photoshop: () => Promise<PhotoshopNow> = async () => ({ state: 'running', ids: ['1'] });

  constructor(
    /** Whether documents that were not opened through Remote control may be reached. */
    readonly all: boolean,
    opened: Iterable<number> = [],
    /** The Photoshop they are open in, as `run` gave it. */
    public run = ''
  ) {
    this.opened = new Set(opened);
  }

  /** Whether the Photoshop that the ids belong to still runs. */
  private same(now: PhotoshopNow): boolean {
    return this.run !== '' && this.run.split('+').every((id) => now.ids?.includes(id));
  }

  /**
   * Photoshop uses ids again after a restart, so nothing that was opened before one is known by its id any more. With
   * several processes at the start there is no telling which one it is, so each of them has to go on. One that comes
   * later is nothing new: opening a file from its folder starts one for a moment.
   */
  private belongsTo(now: PhotoshopNow): void {
    if (this.same(now)) return;
    if (this.run || !now.ids?.length) this.opened.clear();
    this.run = now.ids?.join('+') ?? '';
  }

  isOurs(id: number): boolean {
    return this.opened.has(id);
  }

  /** Opened, or made, through Remote control, by a call that may have started Photoshop. */
  async add(id: number): Promise<void> {
    const now = await this.photoshop().catch(() => undefined);
    if (now) this.belongsTo(now);
    this.opened.add(id);
  }

  /** What `list` finds open and may be named to an AI app, all of it from one and the same Photoshop. */
  async listed<T extends { id: string | number }>(list: () => Promise<readonly T[]>): Promise<T[]> {
    for (let n = 0; n < 2; n++) {
      const now = await this.photoshop();
      // It was found before: this says nothing about what is open.
      if (now.state === 'absent') throw new Error('Photoshop was not found on this computer.');
      this.belongsTo(now);
      if (now.state !== 'running') return [];
      const open = await list();
      if (this.same(await this.photoshop())) return this.seen(open);
    }
    throw new Error('Photoshop was started again just now. Try again in a moment.');
  }

  private seen<T extends { id: string | number }>(open: readonly T[]): T[] {
    const ids = new Set(open.map((d) => Number(d.id)));
    for (const id of this.opened) if (!ids.has(id)) this.opened.delete(id);
    return this.all ? [...open] : open.filter((d) => this.opened.has(Number(d.id)));
  }
}

export interface PhotoshopNow {
  state: 'absent' | 'closed' | 'running';
  /** Its processes, when it runs. */
  ids?: readonly string[];
}

/** The number in "ps:1234". */
export function photoshopId(document: unknown): number | undefined {
  const m = typeof document === 'string' ? /^ps:(\d{1,15})$/.exec(document) : null;
  return m ? Number(m[1]) : undefined;
}

export function remoteDocumentsFromEnv(
  env: Record<string, string | undefined> = process.env
): RemoteDocuments | undefined {
  if (env.EDITMAMEI_REMOTE_CONTROL === undefined) return undefined;
  // One that is held to Photoshop and not told what it may reach there reaches only what it opens itself.
  if (env.EDITMAMEI_REMOTE_DOCUMENTS === undefined && env.EDITMAMEI_EDITOR !== 'photoshop')
    return undefined;
  const run = env.EDITMAMEI_REMOTE_RUN ?? '';
  const opened = (env.EDITMAMEI_REMOTE_OPENED ?? '').split(',').flatMap((d) => {
    const id = photoshopId(d.trim());
    return id === undefined ? [] : [id];
  });
  return new RemoteDocuments(env.EDITMAMEI_REMOTE_DOCUMENTS === 'all', run ? opened : [], run);
}

let current: RemoteDocuments | undefined | null = null;

/** This process's record, or undefined when it serves the person's own apps or an editor of its own. */
export function remoteDocuments(): RemoteDocuments | undefined {
  if (current === null) current = remoteDocumentsFromEnv();
  return current;
}

/** Tests only. */
export function setRemoteDocuments(docs: RemoteDocuments | undefined): void {
  current = docs;
}

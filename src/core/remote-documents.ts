/**
 * Whose the documents open in Photoshop are, in an engine that serves calls from another device. Photoshop is the
 * person's own, so documents may be open there that have nothing to do with Remote control.
 *
 * `EDITMAMEI_REMOTE_DOCUMENTS` switches it on: `all` when the person lets AI apps work on what they have open, `own` when
 * only photos opened through Remote control may be reached. `EDITMAMEI_REMOTE_OPENED` names those opened by an engine
 * before this one. Both are read once, at start.
 */
export class RemoteDocuments {
  private readonly opened: Set<number>;
  /** Whether Photoshop is there, and runs. Asking what is open must not be what starts it. */
  photoshop: () => Promise<'absent' | 'closed' | 'running'> = async () => 'running';

  constructor(
    /** Whether documents that were not opened through Remote control may be reached. */
    readonly all: boolean,
    opened: Iterable<number> = []
  ) {
    this.opened = new Set(opened);
  }

  isOurs(id: number): boolean {
    return this.opened.has(id);
  }

  /** Opened, or made, through Remote control. */
  add(id: number): void {
    this.opened.add(id);
  }

  /** What may be named to an AI app. Photoshop uses ids again after a restart, so one that is closed is forgotten. */
  seen<T extends { id: string | number }>(open: readonly T[]): T[] {
    const ids = new Set(open.map((d) => Number(d.id)));
    for (const id of this.opened) if (!ids.has(id)) this.opened.delete(id);
    return this.all ? [...open] : open.filter((d) => this.opened.has(Number(d.id)));
  }
}

/** The number in "ps:1234". */
export function photoshopId(document: unknown): number | undefined {
  const m = typeof document === 'string' ? /^ps:(\d{1,15})$/.exec(document) : null;
  return m ? Number(m[1]) : undefined;
}

export function remoteDocumentsFromEnv(
  env: Record<string, string | undefined> = process.env
): RemoteDocuments | undefined {
  if (env.EDITMAMEI_REMOTE_CONTROL === undefined || env.EDITMAMEI_REMOTE_DOCUMENTS === undefined)
    return undefined;
  const opened = (env.EDITMAMEI_REMOTE_OPENED ?? '').split(',').flatMap((d) => {
    const id = photoshopId(d.trim());
    return id === undefined ? [] : [id];
  });
  return new RemoteDocuments(env.EDITMAMEI_REMOTE_DOCUMENTS === 'all', opened);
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

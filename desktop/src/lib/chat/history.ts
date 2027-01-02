// Saved chats, the pure half: what is written, what is read back, the title and date lines, and the keeper that
// decides when a save happens. Nothing here touches the disk or the window; the Tauri calls live in history.svelte.ts.
import type { ChatMsg } from './types';

export const NEW_CHAT_TITLE = 'New chat';
const TITLE_MAX = 60;
/** The wait after a turn ends before the chat is written. */
export const SAVE_DELAY_MS = 800;

export interface SavedChat {
  id: string;
  title: string;
  /** Unix seconds of the last save. */
  updated: number;
  messages: number;
}

/** The first user message the person typed, flattened to one line and cut to 60 characters. */
export function chatTitle(messages: readonly ChatMsg[]): string {
  const first = messages.find((m) => m.role === 'user' && !m.fromPanel);
  if (!first || first.role !== 'user') return NEW_CHAT_TITLE;
  // A message with files: what the person typed (not the file contents), or the first file's name.
  const said = first.shown !== undefined ? first.shown || first.attachments?.[0]?.name || '' : first.text;
  // eslint-disable-next-line no-control-regex
  const flat = said.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return NEW_CHAT_TITLE;
  return Array.from(flat).slice(0, TITLE_MAX).join('').trim();
}

/** Whether there is anything worth a saved chat: the person has said something. */
export function isSavable(messages: readonly ChatMsg[]): boolean {
  return messages.some((m) => m.role === 'user');
}

/** The conversation as it is written: a copy without the state that only means something while a turn runs. */
export function serializeChat(messages: readonly ChatMsg[]): ChatMsg[] {
  const copy = JSON.parse(JSON.stringify(messages)) as ChatMsg[];
  for (const m of copy) {
    if (m.role === 'tool') {
      delete m.pending;
      delete m.runs;
    }
    // PDFs are not kept with the chat (their text is in the message).
    if (m.role === 'user') delete m.documents;
  }
  return copy;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const CHIP_KINDS = new Set(['image', 'text', 'file', 'document']);

/** A saved user message, keeping the typed text and file chips only when they have the right shape. */
function userMsg(m: Record<string, unknown>): ChatMsg {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { shown, attachments, documents, ...rest } = m;
  const out = rest as unknown as Extract<ChatMsg, { role: 'user' }>;
  if (typeof shown === 'string') out.shown = shown.slice(0, 100_000);
  if (Array.isArray(attachments)) {
    const chips = attachments.flatMap((a) =>
      isObject(a) && typeof a.name === 'string' && typeof a.kind === 'string' && CHIP_KINDS.has(a.kind)
        ? [{ name: a.name.slice(0, 200), kind: a.kind as 'image' | 'text' | 'file' | 'document' }]
        : []
    );
    if (chips.length) out.attachments = chips;
  }
  return out;
}

/**
 * The conversation as it is opened: shape-checked (an entry that is not a message is dropped), any question still
 * waiting for a yes is a no, and every panel is closed for good. A panel is shown as a line, never run again, because
 * it could repeat what it did.
 */
export function restoreChat(raw: unknown): ChatMsg[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatMsg[] = [];
  for (const m of raw) {
    if (!isObject(m)) continue;
    if (m.role === 'user' && typeof m.text === 'string') out.push(userMsg(m));
    else if (m.role === 'assistant' && typeof m.text === 'string' && Array.isArray(m.toolCalls)) out.push(m as unknown as ChatMsg);
    else if (m.role === 'notice' && typeof m.text === 'string') out.push(m as unknown as ChatMsg);
    else if (m.role === 'tool' && typeof m.callId === 'string' && typeof m.name === 'string' && typeof m.text === 'string') {
      const tool = { ...m, images: Array.isArray(m.images) ? m.images : [], args: isObject(m.args) ? m.args : {}, isError: m.isError === true } as unknown as Extract<
        ChatMsg,
        { role: 'tool' }
      >;
      delete tool.pending;
      delete tool.runs;
      if (tool.approval?.state === 'asking') tool.approval = { ...tool.approval, state: 'denied' };
      if (tool.panel) tool.panelClosed = true;
      out.push(tool);
    }
  }
  return out;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date. */
export function relativeDate(updatedSecs: number, nowSecs: number): string {
  const diff = Math.max(0, nowSecs - updatedSecs);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  const days = Math.floor(diff / 86400);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(updatedSecs * 1000).toLocaleDateString();
}

/** The stored switch: on unless it was turned off. */
export function parseKeepHistory(raw: string | null): boolean {
  if (!raw) return true;
  try {
    return (JSON.parse(raw) as { keep?: unknown }).keep !== false;
  } catch {
    return true;
  }
}

export interface KeeperDeps {
  /** Writes the chat (a new one when `id` is null) and returns its id. */
  save(id: string | null, title: string, messages: ChatMsg[]): Promise<string>;
  messages(): readonly ChatMsg[];
  /** A turn is running. */
  busy(): boolean;
  /** The "Save chats" switch. */
  enabled(): boolean;
  onSaved(id: string): void;
  /** One quiet line; the chat carries on. */
  onError(message: string): void;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** One conversation's place in the saved list. A write that was queued for an earlier conversation keeps its own. */
interface Slot {
  id: string | null;
  /** Deleted from the list: not saved again. */
  detached: boolean;
}

/**
 * Decides when the conversation is written: once a turn has ended and a moment has passed, never while a turn
 * runs, one write at a time. It remembers which saved chat the conversation is. What a write holds is copied when
 * it is asked for, so starting a new chat right after cannot lose the last turn.
 */
export class HistoryKeeper {
  private slot: Slot = { id: null, detached: false };
  private timer: unknown = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: KeeperDeps) {}

  /** The saved chat this conversation is, or null when it has none yet. */
  get id(): string | null {
    return this.slot.id;
  }

  /** A turn finished (done, stopped or failed). */
  turnEnded(): void {
    if (!this.deps.enabled() || this.slot.detached) return;
    this.cancelTimer();
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      void this.flush();
    }, this.deps.delayMs ?? SAVE_DELAY_MS);
  }

  /** Writes now, unless a turn is running, saving is off, or there is nothing to save. */
  flush(): Promise<void> {
    const d = this.deps;
    const slot = this.slot;
    if (d.busy() || !d.enabled() || slot.detached) return this.chain;
    const messages = d.messages();
    if (!isSavable(messages)) return this.chain;
    const title = chatTitle(messages);
    const copy = serializeChat(messages);
    this.chain = this.chain.then(async () => {
      if (slot.detached) return;
      try {
        slot.id = await d.save(slot.id, title, copy);
        d.onSaved(slot.id);
      } catch {
        d.onError('This chat could not be saved on this computer.');
      }
    });
    return this.chain;
  }

  /** New chat: a fresh id on the next save. What is waiting to be saved is written first. */
  reset(): void {
    void this.settle();
    this.slot = { id: null, detached: false };
  }

  /** A saved chat was opened: later saves go to it. */
  adopt(id: string): void {
    void this.settle();
    this.slot = { id, detached: false };
  }

  /** The conversation's saved copy was deleted: stop saving it. */
  detach(): void {
    this.cancelTimer();
    this.slot.detached = true;
    this.slot = { id: null, detached: true };
  }

  /** Writes what waits to be saved, if anything does. */
  settle(): Promise<void> {
    if (this.timer === null) return this.chain;
    this.cancelTimer();
    return this.flush();
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    (this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }
}

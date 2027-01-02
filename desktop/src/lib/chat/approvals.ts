// The chat's approval policy: which calls ask the person, what "Allow for this chat" covers, and what happens to a
// question when the turn stops. Pure, so it is unit tested; the chat store owns one.
import {
  ADD_PHOTO_TOOL,
  ASK_EVERY_TIME,
  alwaysAsks,
  approvalNeed,
  baseName,
  folderReadPaths,
  folderToGrant,
  grantableFolder,
  homeAliases,
  insideFolder,
  isChatDenied,
  parentFolder,
  readPaths,
  samePath,
  savedByName,
  saysYes,
  sidecarPaths,
  sidecarUse,
  writePaths,
  type ApprovalNeed
} from './tools';
import type { EditorName, ToolInfo } from './types';
import type { ToolCall } from './types';

export type Answer = 'allow' | 'allow-chat' | 'allow-folder' | 'deny';
/** What answers a tool card that asks first (ToolCard.svelte). */
export interface CardAnswers {
  decide(callId: string, name: string, answer: Answer): void;
  allowAll(): void;
  /** The folder "Allow this folder for this chat" would grant, or null to not offer it. */
  folderToGrant(name: string, args: Record<string, unknown>): string | null;
}
/** The path with its links followed, or null when it is not there or not on this computer's own drives. */
export type RealPath = (path: string) => Promise<string | null>;
/** Whether anything is at the path itself, a link included, even one that leads nowhere. */
export type EntryAt = (path: string) => Promise<boolean>;
type ToolLike = Partial<Pick<ToolInfo, 'name' | 'annotations' | 'inputSchema'>>;
/**
 * 'all': nothing asks but a read or a save outside the allowed places, replacing or changing a file that is there, or
 * spending credits. 'risky': calls that can
 * discard work, reach the web or name a file ask too.
 */
export type ApprovalMode = 'all' | 'risky';

/**
 * The places a read needs no question for, as the person set them or the system names them (not resolved): the working
 * folder from Settings ('' or null: none), the chat's temporary folder, and the home folder (never allowed itself).
 */
export interface Places {
  work: string | null;
  temp: string | null;
  home: string | null;
  /** The folder files the person asks for are saved to (Settings, else Downloads): a place to SAVE without asking, not to read. */
  saves?: string | null;
}

export class ApprovalPolicy {
  /** Tool names the person allowed for the rest of this chat. */
  private allowed = new Set<string>();
  private pending = new Map<string, (ok: boolean) => void>();
  /** The arguments of each open question, so "allow for this chat" is judged on the call that was asked about. */
  private asked = new Map<string, { name: string; args: Record<string, unknown> }>();
  /** Folders the person allowed for this chat, as resolved paths. */
  private folders: string[] = [];
  /** Files the person attached in this chat (resolved): each may be read, nothing beside or above it. */
  private files: string[] = [];
  /** Settles when every folder grant made so far is in `folders`. */
  private granting: Promise<void> = Promise.resolve();
  /** Bumped by `clear`, so a grant still resolving from before it is dropped. */
  private epoch = 0;
  /** Open questions whose path part a folder grant answered: "allow for this chat" may then cover the tool. */
  private narrowed = new Set<string>();
  /** Calls asked about for a reason that "allow all" never answers (alwaysAsks). */
  private outside = new Set<string>();
  /** Settings files beside raw photos that this chat made, or that the person let it change. */
  private sidecars: string[] = [];
  /** By call, the names of a settings file that was not there when the call was checked (`ran` looks again). */
  private missing = new Map<string, string[]>();

  constructor(
    private lookup: (name: string) => ToolLike | undefined,
    private mode: () => ApprovalMode = () => 'risky',
    private realPath: RealPath = async () => null,
    private places: () => Promise<Places> = async () => ({ work: null, temp: null, home: null }),
    private entryAt: EntryAt = async () => false,
    /** The editor a call goes to, or null when it is not known. */
    private editorOf: (call: ToolCall) => EditorName | null = () => null
  ) {}

  /**
   * null: runs without asking. Tools the chat is never offered are refused whatever the mode; in 'all' mode
   * everything else runs, otherwise the person is asked unless they allowed this tool for the chat.
   */
  needs(call: ToolCall): ApprovalNeed | null {
    if (isChatDenied(call.name)) return { destructive: true, everyTime: true };
    if (this.mode() === 'all') return null;
    const need = approvalNeed(this.lookup(call.name), call.args);
    if (need && !need.everyTime && this.allowed.has(call.name)) return null;
    return need;
  }

  /**
   * As `needs`, and a call that asks only because it names files skips that question when every file it reads lies in
   * a folder the person allowed for this chat. It is then asked about like any call that names no file: never for a
   * read-only tool, once with "allow for this chat" otherwise. Writes, files outside the folders and destructive calls
   * ask as before.
   */
  async check(call: ToolCall): Promise<ApprovalNeed | null> {
    // Some providers number the calls of every reply from the start, so an id can come back.
    this.missing.delete(call.id);
    if (isChatDenied(call.name)) return this.needs(call);
    // The file goes to the person's own account, and the card names it: one question, wherever the file is.
    if (call.name === ADD_PHOTO_TOOL) {
      this.outside.add(call.id);
      return { destructive: false, everyTime: true, toAccount: true };
    }
    // These come first, in every mode, once per call: a file read or saved outside the allowed places, a file replaced
    // or changed, and credits spent.
    const reads = readPaths(call.name, call.args);
    // PhotoCraft puts a file without a folder in its own output folder, the only one it writes to. No other editor takes one.
    const inItsOwn = savedByName(call.name, call.args) && this.editorOf(call) === 'PhotoCraft';
    const writes = inItsOwn ? [] : writePaths(call.name, call.args);
    const always: ApprovalNeed = {
      destructive: this.lookup(call.name)?.annotations?.destructiveHint === true,
      everyTime: true,
      ...(reads === null || (reads.length && !(await this.allInside(reads))) ? { outside: true } : {}),
      ...(writes === null || (writes.length && !(await this.allSavedInside(writes))) ? { writeOutside: true } : {}),
      ...(saysYes(call.args, 'overwrite') ? { overwrite: true } : {}),
      ...((await this.changesSidecar(call)) ? { sidecar: true } : {}),
      ...(saysYes(call.args, 'confirm_adobe_credits') ? { credits: true } : {})
    };
    if (alwaysAsks(always)) {
      this.outside.add(call.id);
      return always;
    }
    const need = this.needs(call);
    if (!need || need.destructive) return need;
    const narrowed = await this.folderNeed(call);
    if (narrowed === undefined) return need;
    if (narrowed) this.narrowed.add(call.id);
    return narrowed;
  }

  /**
   * Whether a call changes a settings file that is beside its raw photo and is not the chat's own. A file counts as the
   * chat's own only once a call that found none has made it (`ran`).
   */
  private async changesSidecar(call: ToolCall): Promise<boolean> {
    const at = sidecarUse(call.name, call.args);
    if (!at) return false;
    const files = sidecarPaths(at.photo);
    if (this.sidecars.some((s) => samePath(s, files[0]))) return false;
    const epoch = this.epoch;
    const there = await Promise.all(files.map((f) => this.entryAt(f).catch(() => true)));
    if (there.includes(true)) return at.use === 'changes';
    if (epoch === this.epoch) this.missing.set(call.id, files);
    return false;
  }

  /** Told of a call that ran without an error: a settings file it made is the chat's own from then on. */
  async ran(call: ToolCall): Promise<void> {
    const files = this.missing.get(call.id);
    if (!files) return;
    this.missing.delete(call.id);
    const epoch = this.epoch;
    const there = await Promise.all(files.map((f) => this.entryAt(f).catch(() => false)));
    if (there.includes(true) && epoch === this.epoch) this.sidecars.push(files[0]);
  }

  /** The folders a read needs no question for, resolved: the working folder, the temporary folder and those allowed. */
  private async roots(): Promise<{ roots: string[]; saves: string | null }> {
    await this.granting;
    const p = await this.places().catch((): Places => ({ work: null, temp: null, home: null }));
    const homes = await this.homes(p.home);
    const roots = [...this.folders];
    const grantable = async (dir: string | null | undefined): Promise<string | null> => {
      if (!dir) return null;
      const real = await this.realPath(dir).catch(() => null);
      return real && grantableFolder(dir, homes) && grantableFolder(real, homes) ? real : null;
    };
    // The temporary folder is the system's; the working folder must be one that could be allowed.
    const temp = p.temp ? await this.realPath(p.temp).catch(() => null) : null;
    const work = await grantable(p.work);
    for (const real of [work, temp]) if (real) roots.push(real);
    return { roots, saves: await grantable(p.saves) };
  }

  /** Every name of the home folder, its resolved one included (homeAliases). */
  private async homes(home: string | null): Promise<string[]> {
    return homeAliases(home, home ? await this.realPath(home).catch(() => null) : null);
  }

  /** Whether every path, links followed, lies in an allowed place or is a file the person attached. */
  private async allInside(paths: string[]): Promise<boolean> {
    const { roots } = await this.roots();
    for (const path of paths) {
      const real = await this.realPath(path).catch(() => null);
      if (!real || !(roots.some((f) => insideFolder(real, f)) || this.files.some((f) => samePath(real, f)))) return false;
    }
    return true;
  }

  /**
   * Whether every file a call saves lies in an allowed place or the export folder: the file itself when it is there
   * (links followed), otherwise its folder followed by its name. An attached file is not a place to save to.
   */
  private async allSavedInside(paths: string[]): Promise<boolean> {
    const { roots: readRoots, saves } = await this.roots();
    const roots = saves ? [...readRoots, saves] : readRoots;
    for (const path of paths) {
      const name = baseName(path);
      const folder = parentFolder(path);
      if (!name || name === '.' || name === '..' || !folder) return false;
      let real = await this.realPath(path).catch(() => null);
      if (!real) {
        // Something is there that does not resolve (a link to nowhere): a save would write through it, so it is outside.
        if (await this.entryAt(path).catch(() => true)) return false;
        const dir = await this.realPath(folder).catch(() => null);
        real = dir ? `${dir.replace(/[\\/]+$/, '')}${/^[A-Za-z]:/.test(dir) ? '\\' : '/'}${name}` : null;
      }
      const at = real;
      if (!at || !roots.some((f) => insideFolder(at, f))) return false;
    }
    return true;
  }

  /** Allows reading files the person attached to a message, for the rest of this chat (each file only). */
  allowFiles(paths: readonly string[]): void {
    const epoch = this.epoch;
    this.granting = this.granting.then(async () => {
      for (const path of paths) {
        const real = await this.realPath(path).catch(() => null);
        if (epoch === this.epoch && real && !this.files.some((f) => samePath(f, real))) this.files.push(real);
      }
    });
  }

  /** The need left once the call's files are known to be inside allowed places; undefined when they are not. */
  private async folderNeed(call: ToolCall): Promise<ApprovalNeed | null | undefined> {
    const reads = folderReadPaths(call.name, call.args);
    if (!reads?.length) return undefined;
    const a = this.lookup(call.name)?.annotations;
    if (a?.destructiveHint === true || ASK_EVERY_TIME.has(call.name)) return undefined;
    if (!(await this.allInside(reads))) return undefined;
    if (a?.readOnlyHint === true || this.allowed.has(call.name)) return null;
    return { destructive: false, everyTime: false };
  }

  /**
   * Adds the folder a call was asked about (a listing's folder, or the folder of the files it reads), once it resolves.
   * Not added: a drive, a root, a mount point, a folder like C:/Users, the home folder or one above it under any of its
   * names, and a folder that is itself a link (it resolves somewhere other than the path the card showed).
   */
  private grantFolder(name: string, args: Record<string, unknown>): void {
    const epoch = this.epoch;
    this.granting = this.granting.then(async () => {
      const homes = await this.homes((await this.places().catch(() => null))?.home ?? null);
      const path = folderToGrant(name, args, homes);
      if (!path) return;
      const real = await this.realPath(path).catch(() => null);
      if (epoch === this.epoch && real && samePath(real, path) && grantableFolder(real, homes) && !this.folders.includes(real))
        this.folders.push(real);
    });
  }

  /** Resolves true when the person allows the call. Stopping the turn (the signal) answers no. */
  ask(call: ToolCall, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      this.pending.get(call.id)?.(false);
      if (signal.aborted) {
        this.pending.delete(call.id);
        resolve(false);
        return;
      }
      this.pending.set(call.id, resolve);
      this.asked.set(call.id, { name: call.name, args: call.args });
      signal.addEventListener('abort', () => this.decide(call.id, call.name, 'deny'), { once: true });
    });
  }

  /**
   * The person's answer. "allow-chat" counts only where no ask-every-time rule applies (or a folder grant answered it)
   * and the tool is not denied. "allow-folder" allows the call and adds its folder (a listing's folder, or the folder of
   * the files it reads) for the rest of the chat.
   */
  decide(callId: string, name: string, answer: Answer): void {
    const resolve = this.pending.get(callId);
    if (!resolve) return;
    this.pending.delete(callId);
    const asked = this.asked.get(callId);
    this.asked.delete(callId);
    // Judged on the call that was asked about, not the name the card passed back.
    name = asked?.name ?? name;
    const args = asked?.args;
    const narrowed = this.narrowed.delete(callId);
    this.outside.delete(callId);
    if (answer === 'allow-chat' && !isChatDenied(name)) {
      const need = approvalNeed(this.lookup(name), args);
      if ((need && !need.everyTime) || narrowed) this.allowed.add(name);
    }
    if (answer === 'allow-folder' && args) this.grantFolder(name, args);
    // A yes covers the settings file only when there was one to ask about.
    const at = answer !== 'deny' && args && !this.missing.has(callId) ? sidecarUse(name, args) : null;
    if (at?.use === 'changes') this.sidecars.push(sidecarPaths(at.photo)[0]);
    resolve(answer !== 'deny');
  }

  /**
   * Answers every open question yes (after the person chose to allow all tools), except one that "allow all" never
   * answers (alwaysAsks): that one stays open, asked about on its own.
   */
  allowAllPending(): void {
    for (const [id, resolve] of [...this.pending]) {
      if (this.outside.has(id)) continue;
      resolve(true);
      this.pending.delete(id);
      this.asked.delete(id);
      this.narrowed.delete(id);
    }
  }

  /** Forgets every "allow for this chat", every allowed folder and attached file, and answers every open question no. */
  clear(): void {
    this.allowed.clear();
    this.folders = [];
    this.files = [];
    this.sidecars = [];
    this.missing.clear();
    this.epoch++;
    this.granting = Promise.resolve();
    this.narrowed.clear();
    this.outside.clear();
    for (const resolve of this.pending.values()) resolve(false);
    this.pending.clear();
    this.asked.clear();
  }
}

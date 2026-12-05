// The chat's approval policy: which calls ask the person, what "Allow for this chat" covers, and what happens to a
// question when the turn stops. Pure, so it is unit tested; the chat store owns one.
import {
  ASK_EVERY_TIME,
  LIST_FOLDER_TOOL,
  approvalNeed,
  folderReadPaths,
  grantableFolder,
  insideFolder,
  isChatDenied,
  samePath,
  type ApprovalNeed
} from './tools';
import type { ToolInfo } from '../engine.svelte';
import type { ToolCall } from './types';

export type Answer = 'allow' | 'allow-chat' | 'allow-folder' | 'deny';
/** The path with its links followed, or null when it is not there or not on this computer's own drives. */
export type RealPath = (path: string) => Promise<string | null>;
type ToolLike = Partial<Pick<ToolInfo, 'name' | 'annotations' | 'inputSchema'>>;
/** 'all': nothing asks. 'risky': calls that can discard work, reach the web or name a file ask. */
export type ApprovalMode = 'all' | 'risky';

export class ApprovalPolicy {
  /** Tool names the person allowed for the rest of this chat. */
  private allowed = new Set<string>();
  private pending = new Map<string, (ok: boolean) => void>();
  /** The arguments of each open question, so "allow for this chat" is judged on the call that was asked about. */
  private asked = new Map<string, { name: string; args: Record<string, unknown> }>();
  /** Folders the person allowed for this chat, as resolved paths. */
  private folders: string[] = [];
  /** Settles when every folder grant made so far is in `folders`. */
  private granting: Promise<void> = Promise.resolve();
  /** Bumped by `clear`, so a grant still resolving from before it is dropped. */
  private epoch = 0;
  /** Open questions whose path part a folder grant answered: "allow for this chat" may then cover the tool. */
  private narrowed = new Set<string>();

  constructor(
    private lookup: (name: string) => ToolLike | undefined,
    private mode: () => ApprovalMode = () => 'risky',
    private realPath: RealPath = async () => null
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
    const need = this.needs(call);
    if (!need || need.destructive || isChatDenied(call.name)) return need;
    const narrowed = await this.folderNeed(call);
    if (narrowed === undefined) return need;
    if (narrowed) this.narrowed.add(call.id);
    return narrowed;
  }

  /** The need left once the call's files are known to be inside allowed folders; undefined when they are not. */
  private async folderNeed(call: ToolCall): Promise<ApprovalNeed | null | undefined> {
    await this.granting;
    if (!this.folders.length) return undefined;
    const reads = folderReadPaths(call.name, call.args);
    if (!reads?.length) return undefined;
    const a = this.lookup(call.name)?.annotations;
    if (a?.destructiveHint === true || ASK_EVERY_TIME.has(call.name)) return undefined;
    for (const p of reads) {
      const real = await this.realPath(p).catch(() => null);
      if (!real || !this.folders.some((f) => insideFolder(real, f))) return undefined;
    }
    if (a?.readOnlyHint === true || this.allowed.has(call.name)) return null;
    return { destructive: false, everyTime: false };
  }

  /**
   * Adds the folder a list call named, once it resolves. Not added: a drive, a root or a folder like C:/Users, and a
   * folder that is itself a link (it resolves somewhere other than the path the card showed).
   */
  private grantFolder(path: unknown): void {
    if (typeof path !== 'string' || !grantableFolder(path)) return;
    const epoch = this.epoch;
    this.granting = this.granting.then(async () => {
      const real = await this.realPath(path).catch(() => null);
      if (epoch === this.epoch && real && samePath(real, path) && grantableFolder(real) && !this.folders.includes(real)) this.folders.push(real);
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
   * and the tool is not denied. "allow-folder" allows a folder listing and adds its folder for the rest of the chat.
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
    if (answer === 'allow-chat' && !isChatDenied(name)) {
      const need = approvalNeed(this.lookup(name), args);
      if ((need && !need.everyTime) || narrowed) this.allowed.add(name);
    }
    if (answer === 'allow-folder' && name === LIST_FOLDER_TOOL) this.grantFolder(args?.path);
    resolve(answer !== 'deny');
  }

  /** Answers every open question yes (after the person chose to allow all tools). */
  allowAllPending(): void {
    for (const resolve of this.pending.values()) resolve(true);
    this.pending.clear();
    this.asked.clear();
    this.narrowed.clear();
  }

  /** Forgets every "allow for this chat" and every allowed folder, and answers every open question no. */
  clear(): void {
    this.allowed.clear();
    this.folders = [];
    this.epoch++;
    this.granting = Promise.resolve();
    this.narrowed.clear();
    for (const resolve of this.pending.values()) resolve(false);
    this.pending.clear();
    this.asked.clear();
  }
}

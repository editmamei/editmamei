// The chat's approval policy: which calls ask the person, what "Allow for this chat" covers, and what happens to a
// question when the turn stops. Pure, so it is unit tested; the chat store owns one.
import { approvalNeed, isChatDenied, type ApprovalNeed } from './tools';
import type { ToolInfo } from '../engine.svelte';
import type { ToolCall } from './types';

export type Answer = 'allow' | 'allow-chat' | 'deny';
type ToolLike = Partial<Pick<ToolInfo, 'name' | 'annotations' | 'inputSchema'>>;
/** 'all': nothing asks. 'risky': calls that can discard work, reach the web or name a file ask. */
export type ApprovalMode = 'all' | 'risky';

export class ApprovalPolicy {
  /** Tool names the person allowed for the rest of this chat. */
  private allowed = new Set<string>();
  private pending = new Map<string, (ok: boolean) => void>();
  /** The arguments of each open question, so "allow for this chat" is judged on the call that was asked about. */
  private asked = new Map<string, Record<string, unknown>>();

  constructor(
    private lookup: (name: string) => ToolLike | undefined,
    private mode: () => ApprovalMode = () => 'risky'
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
      this.asked.set(call.id, call.args);
      signal.addEventListener('abort', () => this.decide(call.id, call.name, 'deny'), { once: true });
    });
  }

  /** The person's answer. "allow-chat" counts only where no ask-every-time rule applies and the tool is not denied. */
  decide(callId: string, name: string, answer: Answer): void {
    const resolve = this.pending.get(callId);
    if (!resolve) return;
    this.pending.delete(callId);
    const args = this.asked.get(callId);
    this.asked.delete(callId);
    if (answer === 'allow-chat') {
      const need = approvalNeed(this.lookup(name), args);
      if (need && !need.everyTime && !isChatDenied(name)) this.allowed.add(name);
    }
    resolve(answer !== 'deny');
  }

  /** Answers every open question yes (after the person chose to allow all tools). */
  allowAllPending(): void {
    for (const resolve of this.pending.values()) resolve(true);
    this.pending.clear();
    this.asked.clear();
  }

  /** Forgets every "allow for this chat" and answers every open question no. */
  clear(): void {
    this.allowed.clear();
    for (const resolve of this.pending.values()) resolve(false);
    this.pending.clear();
    this.asked.clear();
  }
}

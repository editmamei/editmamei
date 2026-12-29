/** One call being put right: its arguments so far, and what the answer will say was changed. */
import type { DocReader } from './read.js';

export type Args = Record<string, unknown>;

/** Another verb call that runs around the call itself, on the same document. */
export interface SideCall {
  verb: string;
  op: string;
  /** Its fields, or how to make them from the main call's result and the document as it is then. */
  args: Args | ((result: Args, read: DocReader) => Promise<Args | undefined>);
  /** Before the call: what puts this one back once the call is over, whether it worked or not. */
  undo?: SideCall;
  /** Put it back also when this call failed, as it may have changed something first. */
  undoAlways?: true;
  /** Before the call: what is wrong with how it went although it worked, which stops the call. */
  check?: (result: Args, read: DocReader) => Promise<string | undefined>;
  /** Before the call: the refusal when it failed or `check` found something wrong. */
  refuse?: (why: string) => string;
  /** Of an undo: only when the call failed. */
  onlyIfFailed?: boolean;
  /** Of a call after: it moves what the call made, so the answer takes the box from it. */
  moves?: true;
  /** Of a call after: what the answer says when it worked, and when it didn't. */
  told?: { done: string; lost: string };
}

export class Work {
  readonly adjusted: string[] = [];
  readonly notDone: string[] = [];
  /** The fields no longer in the call: a call offered instead names them too. */
  readonly gone: string[] = [];
  /** What couldn't be put back: told even when the call itself is refused. */
  readonly left: string[] = [];
  /** Calls to run first; each is run once, also when the call itself is tried again. */
  readonly before: SideCall[] = [];
  /** Calls to run once the call worked. */
  readonly after: SideCall[] = [];
  /** The arguments before a call beside this one took some over: what a refusal is answered from. */
  asked?: Args;

  constructor(public args: Args) {}

  /** Give a field a value; `why` ends the line the answer shows. */
  set(field: string, value: unknown, why: string): void {
    this.args = { ...this.args, [field]: value };
    this.adjusted.push(`${field} ${show(value)} (${why})`);
  }

  /** Change the arguments and say it in one line. */
  replace(args: Args, line: string): void {
    this.args = args;
    this.adjusted.push(line);
  }

  /** Move a value to the field it was meant for. */
  rename(from: string, to: string): void {
    const value = this.args[from];
    this.args = { ...without(this.args, [from]), [to]: value };
    this.adjusted.push(`${from} read as ${to}`);
  }

  /** Hand a setting to a call that runs once this one worked: told as done only when it is. */
  later(args: Args, call: SideCall & { told: { done: string; lost: string } }): void {
    this.args = args;
    this.after.push(call);
  }

  /** Remove fields that mean nothing in this call. */
  drop(fields: readonly string[], why: string): boolean {
    const own = fields.filter((f) => this.args[f] !== undefined);
    if (!own.length) return false;
    this.args = without(this.args, own);
    this.adjusted.push(`${own.join(', ')} not used (${why})`);
    this.gone.push(...own);
    return true;
  }

  /** Remove fields whose effect the person won't get. */
  leaveOut(fields: readonly string[], why: string): boolean {
    const own = fields.filter((f) => this.args[f] !== undefined);
    if (!own.length) return false;
    this.notDone.push(...own.map((f) => `${f} ${show(this.args[f])} (${why})`));
    this.args = without(this.args, own);
    this.gone.push(...own);
    return true;
  }

  /** Remember the call as it is now: what this returns puts it back. */
  mark(): () => void {
    const { args } = this;
    const lists = [this.adjusted, this.notDone, this.before, this.after, this.gone];
    const lengths = lists.map((l) => l.length);
    return () => {
      this.args = args;
      lists.forEach((l, i) => (l.length = lengths[i]!));
    };
  }

  /** Take every change back: the call is then refused for what it asked. */
  reset(args: Args): void {
    this.args = args;
    this.asked = undefined;
    for (const list of [this.adjusted, this.notDone, this.before, this.after, this.gone])
      list.length = 0;
  }

  get changed(): boolean {
    return this.adjusted.length + this.notDone.length + this.after.length > 0;
  }
}

export function without(args: Args, fields: readonly string[]): Args {
  return Object.fromEntries(Object.entries(args).filter(([k]) => !fields.includes(k)));
}

/** A value as the answer shows it, short. */
export function show(value: unknown): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

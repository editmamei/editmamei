// One conversation turn: ask the model, run the tools it calls, repeat until it answers or the step cap.
import { errorText } from '../errors';
import { CancelledError, type ChatMsg, type PanelRef, type Provider, type ToolCall, type ToolSpec, type Usage } from './types';
import type { Outcome } from './results';
import { HOST_MAY_ALLOW, isChatDenied, type ApprovalNeed } from './tools';
import { autoLoad, LOAD_TOOLS, loadedTools, runLoadTools, toolsNow, unknownToolText, type ToolCatalog } from './families';
import { lengthStopSentence } from './local-model';
import { toVerbCall } from './small-tools';

/** The provider's safety checks declined the request, and no other model answered it. */
export const REFUSAL_SENTENCE =
  "The model declined this request under its provider's usage policies. Try asking in other words, or pick another model in Settings.";
/** A hosted model used its whole reply limit before it wrote anything (usually on thinking). */
export const HOSTED_LENGTH_SENTENCE =
  'The model used up its reply limit before it answered (its thinking can use a lot of it). Try asking again, or for something smaller.';
/** A reply that stopped at the limit partway through. */
export const CUT_OFF_SENTENCE = 'The reply was cut off at its length limit. Say "continue" to get the rest.';

/**
 * A backstop against a runaway loop, not a working limit: long jobs (a whole set of photos) take many steps, and the
 * real guard is `STUCK_REPEATS` below. The person can always press Stop.
 */
export const DEFAULT_MAX_STEPS = 500;
/** The same tool calls this many steps in a row mean the model is stuck: pause instead of running them again. */
export const STUCK_REPEATS = 3;
/** One reply may ask for this many tool calls; the rest are dropped and the turn pauses, as for a repeat. */
export const MAX_CALLS_PER_REPLY = 24;
/**
 * For a provider that charges per call (Editmamei AI): a lower step cap, and a pause when one tool fails this many
 * times in a row, since a model can loop on a failing tool with different arguments each time.
 */
export const METERED_MAX_STEPS = 60;
export const METERED_MAX_FAILURES = 3;
/**
 * With `moveOn`: how many tools one turn may switch off, and, counted apart, how many of its steps may ask for what is not
 * run (a repeat, or a tool that is switched off), before it pauses after all.
 */
export const MOVE_ON_LIMIT = 4;

export interface ToolRun extends Outcome {
  panel?: PanelRef;
  /** The host left the call out (one that it waits for failed): its error says nothing about the tool, so it is not counted. */
  notRun?: boolean;
}

export interface TurnDeps {
  provider: Provider;
  system: string;
  /** The tools offered to the model; a call to any other name is refused without touching the engine. Unused with `catalog`. */
  tools: ToolSpec[];
  /**
   * Tools load by family: the model is offered the core and the families loaded so far in this conversation, loads
   * more with load_tools (answered here, never by runTool), and a call to a tool whose family is not loaded loads it.
   * A function is asked at each step, where the tools depend on what the turn has opened.
   */
  catalog?: ToolCatalog | (() => ToolCatalog);
  runTool: (call: ToolCall, signal: AbortSignal) => Promise<ToolRun>;
  /**
   * Tools the chat denies (tools.ts, CHAT_DENIED) that this host runs all the same, because what stands behind it holds
   * each call to rules of its own. Only those of HOST_MAY_ALLOW count, so never one that runs code. Left out: none.
   */
  allowed?: ReadonlySet<string>;
  /** Whether a call needs the user's yes first (not read-only, not already allowed for this chat). Left out: none do. */
  needsApproval?: (call: ToolCall) => ApprovalNeed | null | Promise<ApprovalNeed | null>;
  /** Asks the user; resolves true to run the call. Must resolve false when the signal aborts. */
  approve?: (call: ToolCall, signal: AbortSignal) => Promise<boolean>;
  maxSteps?: number;
  /**
   * One tool failing this many times in a row (counting only its own calls; a success resets it) pauses the turn once
   * the step's calls are answered. A declined or stopped call doesn't count. Left out: no limit.
   */
  maxFailures?: number;
  /** The model thinks before it answers (names a faster alternative when a reply runs out of room). */
  thinkingModel?: boolean;
  /** Told the tokens of each request the provider reports them for (the context meter). */
  onUsage?: (usage: Usage) => void;
  /**
   * The model is offered small tools (small-tools.ts, withSmallTools): each call to one runs as its verb's call, and one
   * missing a setting is refused with what it needs. A function stands in for toVerbCall, for a host with small tools of
   * its own.
   */
  smallTools?: boolean | ((call: ToolCall) => ToolCall);
  /**
   * Where nobody sits watching to say "continue": a tool that keeps failing is switched off for the rest of the turn and
   * a step repeated without end is not run, each with a word to the model, and the turn goes on without them. It pauses
   * once MOVE_ON_LIMIT is used up. A tool counts as failing by `maxFailures`, so without that none is switched off. Left
   * out: it pauses at the first.
   */
  moveOn?: boolean;
}

/** How a run ended: an answer, the person stopping it, the step limit, the same step repeated (stuck), or an error. */
export type TurnEnd = 'done' | 'step_limit' | 'stuck' | 'stopped' | 'error';

/**
 * How a server's run ended: also 'pause' (out of time for this run, every call answered: run it again to go on) and
 * 'halted' (a provider or tool runner threw TurnHalt).
 */
export type RunEnd = TurnEnd | 'pause' | 'halted';

/**
 * Thrown by the provider's `complete` or by `runTool` (not by `approve`, where any throw is a no) to end the turn on
 * purpose (a limit was reached, the account signed out). The turn stops with `notice` shown to the person, and the calls not yet
 * run are answered as not run.
 */
export class TurnHalt extends Error {
  constructor(
    readonly notice: string,
    /** The thrower's own name for why, for its records; the loop does not read it. */
    readonly reason = 'halted'
  ) {
    super(notice);
    this.name = 'TurnHalt';
  }
}

/** A run's counters. A server keeps them with the conversation, so a turn that pauses goes on where it was. */
export interface TurnState {
  /** Model replies so far in this turn. */
  steps: number;
  lastCalls: string;
  repeats: number;
  /** Failures in a row, by the name of the tool that ran: for a small tool its verb. */
  failures: Record<string, number>;
  /** With `moveOn`: the tools switched off for this turn, and how many steps asked for a repeat or for one of them. */
  off?: string[];
  held?: number;
  /** The small tools seen to run as one that is switched off: no longer offered either, and not counted as switched off. */
  hidden?: string[];
}

/** A fresh set of counters: one for each message the person sends, kept across that turn's pauses. */
export const newTurnState = (): TurnState => ({ steps: 0, lastCalls: '', repeats: 0, failures: {} });

/** A TurnHalt, also one made by another copy of this module (a server can bundle it twice). */
const asHalt = (e: unknown): TurnHalt | null =>
  e instanceof TurnHalt ? e : e instanceof Error && e.name === 'TurnHalt' && typeof (e as TurnHalt).notice === 'string' ? (e as TurnHalt) : null;

export interface ServerTurnDeps extends TurnDeps {
  /**
   * Asked before each model call; true ends the run with 'pause'. It is not asked while a reply's calls run, so a run
   * can go past it by those calls' time.
   */
  shouldPause?: () => boolean;
  /**
   * Awaited when a call starts to ask the person (its card pending and asking), right before a call runs (pending, and
   * allowed if it asked), and once a reply's calls are all answered: a server saves the history here, so after a
   * cut-short run settleInterrupted can tell a call that may have run from one that never started. A save the server
   * makes itself (inside `approve`, say) is followed by this one before the call runs. It is not called when the run
   * returns: the caller saves then. If it throws, the run ends with that error and the history may hold a pending call:
   * settle it before going on.
   */
  onChange?: () => void | Promise<void>;
  /** The counters, carried across pauses (updated in place). Left out: a fresh set. Start a new one for each message. */
  state?: TurnState;
}

/** The text of a call that was running when its run was cut short (a deploy, the platform moving the server). */
export const INTERRUPTED_TEXT = 'Interrupted: this may or may not have run. Check the result before you go on.';
/** The text of a call that was cut short before it started. */
export const NOT_STARTED_TEXT = 'Not run: the turn was interrupted before this step.';

/**
 * Makes a history whose run was cut short valid to go on from: drops an empty reply placeholder, answers calls that were
 * running as interrupted, and answers the newest reply's calls that never started. Returns whether it changed anything.
 */
export function settleInterrupted(history: ChatMsg[]): boolean {
  let changed = false;
  const last = history[history.length - 1];
  if (last?.role === 'assistant' && !last.text && !last.toolCalls.length && !last.error) {
    history.pop();
    changed = true;
  }
  for (const m of history) {
    if (m.role === 'tool' && m.pending) {
      // A call still waiting for the person's answer never ran.
      const asking = m.approval?.state === 'asking';
      if (asking) m.approval = { ...m.approval!, state: 'denied' };
      delete m.runs;
      finish(m, { text: asking ? NOT_STARTED_TEXT : INTERRUPTED_TEXT, images: [], isError: true });
      changed = true;
    }
  }
  let at = history.length - 1;
  while (at >= 0 && history[at].role !== 'assistant') at--;
  if (at < 0) return changed;
  // Each answer goes where it belongs in the order of the calls: a provider refuses one that comes after a later message.
  const reply = history[at] as Assistant;
  for (const c of reply.toolCalls) {
    const answer = history.findIndex((m, i) => i > at && m.role === 'tool' && m.callId === c.id);
    if (answer >= 0) {
      at = answer;
      continue;
    }
    history.splice(++at, 0, { role: 'tool', callId: c.id, name: c.name, args: c.args, text: NOT_STARTED_TEXT, images: [], isError: true });
    changed = true;
  }
  return changed;
}

type Assistant = Extract<ChatMsg, { role: 'assistant' }>;
type Tool = Extract<ChatMsg, { role: 'tool' }>;

/** With `moveOn`, what the model reads for a step it keeps repeating, and for a tool that keeps failing. */
const HELD_TEXT =
  'Not run: you have done exactly this over and over, and the answer will not change. Go on to the next step. If the work is done, export it if you have not, then say so.';
const OFF_TEXT = (name: string) =>
  `${name} keeps failing, so it is switched off for now. Do that part another way or leave it out, and finish the rest.`;

/** What the model sees: the conversation without the notices. */
export const modelView = (history: ChatMsg[]): ChatMsg[] => history.filter((m) => m.role !== 'notice');

const isAbort = (e: unknown, signal: AbortSignal) =>
  e instanceof CancelledError || signal.aborted || (e instanceof Error && e.name === 'AbortError');

/**
 * Appends to `history` in place (the caller's reactive array), so a screen renders the turn as it happens.
 * The user's message must already be the last entry.
 */
export async function runTurn(history: ChatMsg[], deps: TurnDeps, signal: AbortSignal): Promise<TurnEnd> {
  const end = await run(history, deps, signal);
  // The app has no server's deps, so no pause; a TurnHalt has shown its notice and counts as an error.
  return end === 'pause' || end === 'halted' ? 'error' : end;
}

/**
 * The same turn for a server that runs it in pieces: it pauses when `shouldPause` says so, saves through `onChange`, and
 * keeps its counters in `state`. To go on after a pause, call it again with the same history and state. After a run was
 * cut short without a pause, call settleInterrupted first.
 */
export async function runServerTurn(history: ChatMsg[], deps: ServerTurnDeps, signal: AbortSignal): Promise<RunEnd> {
  return run(history, deps, signal);
}

async function run(history: ChatMsg[], deps: ServerTurnDeps, signal: AbortSignal): Promise<RunEnd> {
  const maxSteps = deps.maxSteps ?? DEFAULT_MAX_STEPS;
  const state = deps.state ?? newTurnState();
  const failures = state.failures;
  const denied = (name: string) => isChatDenied(name) && !(HOST_MAY_ALLOW.has(name) && deps.allowed?.has(name));
  // Own keys only: a tool may be named like an Object member ("constructor"), and the record may come back from JSON.
  const tally = (name: string, failed: boolean) => {
    if (failed) {
      const n = (Object.prototype.hasOwnProperty.call(failures, name) ? failures[name] : 0) + 1;
      // defineProperty, so "__proto__" is a key like any other and not the prototype setter.
      Object.defineProperty(failures, name, { value: n, enumerable: true, writable: true, configurable: true });
    } else delete failures[name];
  };
  const hide = (name: string) => {
    if (!state.hidden?.includes(name)) state.hidden = [...(state.hidden ?? []), name];
  };
  // Awaited only when there is one, so the app's turn keeps its timing.
  const onChange = deps.onChange;

  while (state.steps < maxSteps) {
    if (deps.shouldPause?.()) return 'pause';
    const catalog = typeof deps.catalog === 'function' ? deps.catalog() : deps.catalog;
    const toolSet = catalog ? { all: catalog.specs, deferred: new Set(catalog.specs.map((s) => s.name).filter((n) => !catalog.core.has(n))) } : undefined;
    history.push({ role: 'assistant', text: '', toolCalls: [] });
    const msg = history[history.length - 1] as Assistant; // the reactive proxy, so streamed text shows up
    // What is loaded comes from the conversation itself, so it holds across turns and in a reopened chat.
    const loaded = catalog ? loadedTools(history, catalog) : new Set<string>();
    const off = new Set(state.off);
    const gone = new Set([...off, ...(state.hidden ?? [])]);
    const tools = (catalog ? toolsNow(catalog, loaded) : deps.tools).filter((t) => !gone.has(t.name));
    const offered = new Set(tools.map((t) => t.name));
    let reply;
    try {
      reply = await deps.provider.complete({
        system: deps.system,
        messages: modelView(history.slice(0, -1)),
        tools,
        ...(toolSet ? { toolSet } : {}),
        signal,
        onText: (d) => {
          msg.text += d;
        }
      });
    } catch (e) {
      const halt = asHalt(e);
      if (halt) {
        if (!msg.text) history.pop();
        history.push({ role: 'notice', text: halt.notice });
        return 'halted';
      }
      if (isAbort(e, signal)) {
        if (!msg.text) history.pop();
        history.push({ role: 'notice', text: 'Stopped.' });
        return 'stopped';
      }
      msg.error = errorText(e);
      return 'error';
    }
    if (reply.usage) deps.onUsage?.(reply.usage);
    msg.text = reply.text;
    msg.toolCalls = reply.toolCalls;
    if (reply.extra) {
      msg.extra = reply.extra;
      msg.extraFrom = reply.extraFrom;
    }
    if (reply.notice) history.push({ role: 'notice', text: reply.notice });
    if (reply.stopReason === 'refusal') {
      msg.text = '';
      msg.toolCalls = [];
      msg.error = REFUSAL_SENTENCE;
      return 'done';
    }
    if (!reply.toolCalls.length) {
      // A reply with nothing in it would otherwise render as nothing at all: say why instead.
      if (!reply.text.trim()) {
        msg.error =
          reply.stopReason === 'length'
            ? deps.provider.id === 'ollama'
              ? lengthStopSentence(deps.thinkingModel === true)
              : HOSTED_LENGTH_SENTENCE
            : 'The model finished without an answer. Try asking again, or in other words.';
      } else if (reply.stopReason === 'length') {
        history.push({ role: 'notice', text: CUT_OFF_SENTENCE });
      }
      return 'done';
    }

    const calls = JSON.stringify(reply.toolCalls.map((c) => [c.name, c.args]));
    state.repeats = calls === state.lastCalls ? state.repeats + 1 : 1;
    state.lastCalls = calls;
    // The step itself is not run again; the model is told so, and goes on.
    const held = state.repeats >= STUCK_REPEATS && deps.moveOn === true && (state.held ?? 0) < MOVE_ON_LIMIT;
    if (held) {
      state.held = (state.held ?? 0) + 1;
      // One short of the limit, with lastCalls kept: the same step again is held at once, and any other starts a new count.
      state.repeats = STUCK_REPEATS - 1;
    }
    if (state.repeats >= STUCK_REPEATS) {
      if (msg.text.trim()) msg.toolCalls = [];
      else history.pop();
      history.push({
        role: 'notice',
        text: `The assistant asked for the same step ${STUCK_REPEATS} times in a row, so it paused. Say "continue" to let it try again, or tell it what to do differently.`
      });
      return 'stuck';
    }

    const tooMany = reply.toolCalls.length > MAX_CALLS_PER_REPLY;
    if (tooMany) msg.toolCalls = reply.toolCalls.slice(0, MAX_CALLS_PER_REPLY);
    let halt = null as TurnHalt | null;
    let askedOff: string | undefined;
    /** The newest card of this step by the name its failures count under. */
    const cards = new Map<string, Tool>();
    for (const call of msg.toolCalls) {
      history.push({
        role: 'tool',
        callId: call.id,
        name: call.name,
        args: call.args,
        text: '',
        images: [],
        isError: false,
        pending: true
      });
      const card = history[history.length - 1] as Tool;
      if (halt) {
        finish(card, { text: `Not run: ${halt.notice}`, images: [], isError: true });
        continue;
      }
      if (signal.aborted) {
        finish(card, { text: 'Not run: the user stopped the turn.', images: [], isError: true });
        continue;
      }
      if (held) {
        finish(card, { text: HELD_TEXT, images: [], isError: true });
        continue;
      }
      const count = (name: string, failed: boolean) => {
        tally(name, failed);
        cards.set(name, card);
      };
      // A host's function that throws answers its call, like a tool that does: no card is left waiting.
      const threw = (e: unknown, name: string) => {
        const stop = asHalt(e);
        if (stop) {
          halt = stop;
          finish(card, { text: stop.notice, images: [], isError: true });
          return;
        }
        const aborted = isAbort(e, signal);
        finish(card, { text: aborted ? 'Stopped by the user.' : errorText(e), images: [], isError: true });
        if (!aborted) count(name, true);
      };
      if (gone.has(call.name)) {
        askedOff = call.name;
        finish(card, { text: OFF_TEXT(call.name), images: [], isError: true });
        continue;
      }
      if (denied(call.name)) {
        finish(card, { text: `"${call.name}" is not available in the chat.`, images: [], isError: true });
        count(call.name, true);
        continue;
      }
      if (catalog && call.name === LOAD_TOOLS) {
        // The app's own tool: it only changes which tools the model sees, so it is never asked about, in either mode.
        const run = runLoadTools(call.args, catalog, loaded, gone);
        finish(card, run);
        if (run.loaded?.length) {
          card.loaded = run.loaded;
          for (const n of run.loaded) loaded.add(n);
        }
        // With moveOn it is never switched off: without it no other family could be reached.
        if (!deps.moveOn) count(call.name, run.isError);
        continue;
      }
      if (!offered.has(call.name)) {
        // A tool the chat has, whose family is not loaded: load it and have the model call again (it never saw the
        // tool's settings). Not a failure: the next call goes through.
        const load = catalog ? autoLoad(call.name, catalog, loaded, gone) : null;
        if (load) {
          finish(card, load);
          // Set even when empty (loaded earlier in this reply): the screen leaves a held call out (steps.ts).
          card.loaded = load.loaded ?? [];
          for (const n of load.loaded ?? []) loaded.add(n);
          continue;
        }
        finish(card, {
          text: catalog ? unknownToolText(call.name, catalog) : `Unknown tool "${call.name}". Use one of the tools you were given.`,
          images: [],
          isError: true
        });
        count(call.name, true);
        continue;
      }
      // A small tool's call runs as its verb's call, so every check from here on sees the verb, and the verb is what is
      // counted and switched off. The card and the model keep the call as it was made.
      let verbCall: ToolCall;
      try {
        verbCall = typeof deps.smallTools === 'function' ? deps.smallTools(call) : deps.smallTools ? toVerbCall(call) : call;
      } catch (e) {
        threw(e, call.name);
        continue;
      }
      if (off.has(verbCall.name)) {
        askedOff = call.name;
        hide(call.name);
        finish(card, { text: OFF_TEXT(call.name), images: [], isError: true });
        continue;
      }
      if (verbCall.invalid) {
        finish(card, { text: verbCall.invalid, images: [], isError: true });
        count(verbCall.name, true);
        continue;
      }
      if (denied(verbCall.name)) {
        finish(card, { text: `"${verbCall.name}" is not available in the chat.`, images: [], isError: true });
        count(verbCall.name, true);
        continue;
      }
      let need: ApprovalNeed | null;
      try {
        need = (await deps.needsApproval?.(verbCall)) ?? null;
      } catch (e) {
        // Nobody could say whether it has to ask, so it does not run.
        threw(e, verbCall.name);
        continue;
      }
      if (signal.aborted) {
        finish(card, { text: 'Not run: the user stopped the turn.', images: [], isError: true });
        continue;
      }
      if (need) {
        if (!deps.approve) {
          finish(card, { text: 'The user declined this action.', images: [], isError: true });
          continue;
        }
        card.approval = { ...need, state: 'asking' };
        if (verbCall !== call) card.runs = { name: verbCall.name, args: verbCall.args };
        // Saved while it asks: cut short here, the call never ran.
        if (onChange) await onChange();
        let ok = false;
        try {
          ok = await deps.approve(verbCall, signal);
        } catch {
          ok = false;
        }
        delete card.runs;
        if (!ok || signal.aborted) {
          card.approval = { ...need, state: 'denied' };
          finish(
            card,
            signal.aborted
              ? { text: 'Not run: the user stopped the turn.', images: [], isError: true }
              : { text: 'The user declined this action.', images: [], isError: true }
          );
          continue;
        }
        card.approval = { ...need, state: 'allowed' };
      }
      // Saved with this call pending (and allowed, if it asked) right before it runs: cut short from here on, it may have run.
      if (onChange) await onChange();
      try {
        const run = await deps.runTool(verbCall, signal);
        finish(card, run);
        if (!run.notRun) count(verbCall.name, run.isError);
      } catch (e) {
        threw(e, verbCall.name);
      }
    }
    // Counted before the save, so a run that is cut short right after it does not lose the count.
    state.steps++;
    if (askedOff !== undefined) state.held = (state.held ?? 0) + 1;
    if (onChange && msg.toolCalls.length) await onChange();
    if (halt) {
      history.push({ role: 'notice', text: halt.notice });
      return 'halted';
    }
    if (signal.aborted) {
      history.push({ role: 'notice', text: 'Stopped.' });
      return 'stopped';
    }
    if (tooMany) {
      history.push({
        role: 'notice',
        text: `The assistant asked for ${reply.toolCalls.length} steps at once, so it ran the first ${MAX_CALLS_PER_REPLY} and paused. Say "continue" to let it carry on, or tell it what to do differently.`
      });
      return 'stuck';
    }
    // Not a failure and, with other settings each time, not a repeat: without a count of its own nothing would end it.
    if (askedOff !== undefined && (state.held ?? 0) > MOVE_ON_LIMIT) {
      history.push({
        role: 'notice',
        text: `The assistant kept asking for "${askedOff}", which keeps failing, so it paused. Say "continue" to let it try again, or tell it what to do differently.`
      });
      return 'stuck';
    }
    const failing = deps.maxFailures ? Object.entries(failures).filter(([, n]) => n >= deps.maxFailures!) : [];
    const switchedOff = deps.moveOn ? failing.splice(0, MOVE_ON_LIMIT - off.size) : [];
    for (const [name] of switchedOff) {
      state.off = [...(state.off ?? []), name];
      tally(name, false);
      const card = cards.get(name);
      if (!card) continue;
      // The model knows it by the name it called, which goes too.
      if (card.name !== name) hide(card.name);
      card.text += `\n\n${OFF_TEXT(card.name)}`;
    }
    if (switchedOff.length && onChange) await onChange();
    if (failing.length) {
      const [name, times] = failing[0]!;
      history.push({
        role: 'notice',
        text: `"${cards.get(name)?.name ?? name}" failed ${times} times in a row, so the assistant paused. Say "continue" to let it try again, or tell it what to do differently.`
      });
      return 'stuck';
    }
  }
  history.push({
    role: 'notice',
    text: `Paused after ${maxSteps} steps. Say "continue" to let the assistant carry on.`
  });
  return 'step_limit';
}

function finish(card: Tool, run: ToolRun) {
  card.text = run.text;
  card.images = run.images;
  card.isError = run.isError;
  if (run.panel) card.panel = run.panel;
  card.pending = false;
}

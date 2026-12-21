// How the conversation is laid out: each message on its own, except a run of tool calls, which folds into one row of
// steps that opens to show each card. A reply with nothing in it but its calls shows nothing, so it does not break a run;
// neither does a call held back while its tools loaded.
import type { ChatMsg, ImagePart } from './types';

type Tool = Extract<ChatMsg, { role: 'tool' }>;

/** A tool call and where it is in the conversation. */
export interface Step {
  m: Tool;
  i: number;
}

export type ConversationItem = { kind: 'message'; m: ChatMsg; i: number } | { kind: 'steps'; steps: Step[] };

/** Fewer calls than this in a row show as cards of their own. */
export const FOLD_FROM = 2;

/** A reply that shows nothing: no text, no error, only its calls. */
const silent = (m: ChatMsg) => m.role === 'assistant' && !m.text && !m.error;

/**
 * A call held back while its tools loaded (families.ts): the model calls again at once, and that call is the step, so
 * this one shows nothing and is not counted as one that didn't work.
 */
export const heldWhileLoading = (m: ChatMsg): boolean =>
  m.role === 'tool' && !m.pending && m.isError && m.loaded !== undefined;

export function conversationItems(messages: readonly ChatMsg[]): ConversationItem[] {
  const out: ConversationItem[] = [];
  let run: Step[] = [];
  const flush = () => {
    if (run.length >= FOLD_FROM) out.push({ kind: 'steps', steps: run });
    else for (const s of run) out.push({ kind: 'message', m: s.m, i: s.i });
    run = [];
  };
  messages.forEach((m, i) => {
    if (heldWhileLoading(m) || silent(m)) return;
    if (m.role === 'tool') run.push({ m, i });
    else {
      flush();
      out.push({ kind: 'message', m, i });
    }
  });
  flush();
  return out;
}

/** What a folded row shows. */
export interface StepsSummary {
  count: number;
  failed: number;
  /** A call is still running. */
  running: boolean;
  /** A call waits for the person's answer: the row stays open, so the question shows. */
  asking: boolean;
  /** The newest call, which the row names. */
  newest: Tool;
  /** The newest picture a call returned. */
  image?: ImagePart;
}

export function stepsSummary(steps: readonly Step[]): StepsSummary {
  const tools = steps.map((s) => s.m);
  const done = tools.filter((t) => !t.pending);
  return {
    count: tools.length,
    failed: done.filter((t) => t.isError && t.approval?.state !== 'denied').length,
    running: tools.some((t) => t.pending),
    asking: tools.some((t) => t.approval?.state === 'asking'),
    newest: tools[tools.length - 1],
    image: [...tools].reverse().find((t) => t.images.length)?.images[0]
  };
}

/** The row's count: "3 steps", "3 steps · 1 didn't work". */
export function stepsCountText(s: Pick<StepsSummary, 'count' | 'failed'>): string {
  const n = `${s.count} step${s.count === 1 ? '' : 's'}`;
  return s.failed ? `${n} · ${s.failed} didn't work` : n;
}

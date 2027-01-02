// What the window tells the app's usage statistics (docs/privacy.md, "The Editmamei Desktop app"). The window reports raw
// facts only: a provider kind, a model name as chosen, a screen id, an outcome. Rust maps them onto fixed lists (model
// names under a strict rule) and drops anything else, and it is the only code that checks the setting or sends.
// Every call here is fire-and-forget: statistics never change what the app does or show an error.
import { invoke } from '@tauri-apps/api/core';
import { isCurrentClient, type StatusReport } from './cli';
import type { ModelEntry } from './chat/models';
import { PROVIDER_PRESETS, type SavedProvider } from './chat/openai';
import type { ProviderKind } from './chat/settings.svelte';
import type { ChatMsg } from './chat/types';
import type { TurnEnd } from './chat/loop';

export type KindToken = 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'ollama' | 'other';
export type ErrorClass = 'auth' | 'rate_limit' | 'network' | 'refused' | 'other';

export interface Bump {
  name: string;
  kind?: KindToken;
  key?: string;
  n?: number;
}

/** A provider and model as set up. The model is the name as typed or picked; Rust decides whether it may be sent. */
export interface ModelRef {
  kind: KindToken;
  model: string;
}

const HOSTED_KINDS = ['openai', 'gemini', 'openrouter'];
const norm = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase();

/** The kind of a saved OpenAI-compatible provider: a preset's id when its address is that preset's, else `other`. The address is never sent. */
export function providerKindOfBase(baseUrl: string): KindToken {
  const preset = PROVIDER_PRESETS.find((p) => norm(p.baseUrl) === norm(baseUrl));
  return preset && HOSTED_KINDS.includes(preset.id) ? (preset.id as KindToken) : 'other';
}

/**
 * The class of a provider failure, from the sentence the app shows for it (the status code and phrases the Rust
 * commands write). The message itself is never sent, only the class.
 */
export function providerErrorClass(message: string): ErrorClass {
  const m = message.toLowerCase();
  if (/did not accept the api key|status (401|403)\b/.test(m)) return 'auth';
  if (/rate limit|status 429\b/.test(m)) return 'rate_limit';
  if (/refus|content policy|content filter|safety|blocked/.test(m)) return 'refused';
  if (/could not be sent|did not answer|unreadable answer|larger than this app accepts|timed out|status (408|502|503|504)\b/.test(m)) {
    return 'network';
  }
  return 'other';
}

/** Editmamei AI counts the same whether an account or a key pays for it, and whichever of its models answers. */
const EDITMAMEI_AI: ModelRef = { kind: 'other', model: 'editmamei-ai' };

/** The provider and model a chat run uses, from the chat settings and the saved provider it points at. */
export function chatTarget(
  s: { provider: ProviderKind; anthropicModel: string; ollamaModel: string },
  saved?: Pick<SavedProvider, 'base_url' | 'model'>
): ModelRef | null {
  if (s.provider === 'editmamei') return EDITMAMEI_AI;
  if (s.provider === 'anthropic') return { kind: 'anthropic', model: s.anthropicModel };
  if (s.provider === 'ollama') return { kind: 'ollama', model: s.ollamaModel };
  return saved ? { kind: providerKindOfBase(saved.base_url), model: saved.model } : null;
}

const END_COUNTER: Record<TurnEnd, string> = {
  done: 'end_done',
  stopped: 'end_user_stopped',
  step_limit: 'end_step_limit',
  stuck: 'end_stuck',
  error: 'end_error'
};

/** Steps (model replies) and tool calls the messages added since `from`. */
export function countRun(messages: ChatMsg[], from: number): { steps: number; toolCalls: number } {
  let steps = 0;
  let toolCalls = 0;
  for (const m of messages.slice(from)) {
    if (m.role === 'assistant') steps++;
    else if (m.role === 'tool') toolCalls++;
  }
  return { steps, toolCalls };
}

/** The message of a failed model reply in this run, if the run ended on one. */
export function lastReplyError(messages: ChatMsg[], from: number): string | undefined {
  for (let i = messages.length - 1; i >= from; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.error) return m.error;
  }
  return undefined;
}

export interface RunFacts {
  mode: 'plan' | 'edit';
  /** Null when nothing was sent: the message counts, and no run began that could end. */
  end: TurnEnd | null;
  steps: number;
  toolCalls: number;
  panels: number;
  target: ModelRef | null;
  /** The failure's message when the run ended on a provider error; only its class is reported. */
  errorMessage?: string;
}

/** Everything one finished chat run adds to the session's counts. */
export function runBumps(r: RunFacts): Bump[] {
  const out: Bump[] = [
    { name: 'chat_runs' },
    { name: r.mode === 'plan' ? 'runs_plan' : 'runs_edit' },
    ...(r.end ? [{ name: END_COUNTER[r.end] }] : [])
  ];
  if (r.steps > 0) out.push({ name: 'chat_steps', n: r.steps });
  if (r.toolCalls > 0) out.push({ name: 'chat_tool_calls', n: r.toolCalls });
  if (r.panels > 0) out.push({ name: 'panels_shown', n: r.panels });
  if (r.target) {
    const t = { kind: r.target.kind, key: r.target.model };
    out.push({ name: 'model_runs', ...t });
    if (r.steps > 0) out.push({ name: 'model_steps', ...t, n: r.steps });
    if (r.end === 'error' && r.errorMessage !== undefined) {
      out.push({ name: 'model_errors', ...t });
      out.push({ name: 'provider_error', kind: r.target.kind, key: providerErrorClass(r.errorMessage) });
    }
  }
  return out;
}

export function bump(b: Bump): void {
  void invoke('telemetry_bump', { name: b.name, kind: b.kind ?? null, key: b.key ?? null, n: b.n ?? null }).catch(() => {});
}

export function reportRun(r: RunFacts): void {
  for (const b of runBumps(r)) bump(b);
}

/** A visit to a screen (the sidebar's ids); Rust counts only the five it lists. */
export function screenVisit(id: string): void {
  void invoke('telemetry_screen', { id }).catch(() => {});
}

export type EngineOutcome = 'ready' | 'failed' | 'timed_out';

/** How the engine's start ended: ready, a start that took too long, or any other failure. */
export function engineOutcome(status: 'ready' | 'error', error: string): EngineOutcome {
  if (status === 'ready') return 'ready';
  return /timed out|timeout/i.test(error) ? 'timed_out' : 'failed';
}

export interface LaunchInfo {
  engine: EngineOutcome;
  engine_ms: number | null;
  photoshop: boolean;
  gimp: boolean;
  models: ModelRef[];
  chat: ModelRef | null;
  apps: string[];
  license: boolean;
  approvals: 'all' | 'risky';
}

export interface LaunchInput {
  engine: EngineOutcome;
  engineMs: number | null;
  status: StatusReport | null;
  launcher: string;
  license: boolean;
  entries: ModelEntry[];
  providers: Pick<SavedProvider, 'id' | 'base_url'>[];
  chat: ModelRef | null;
  approvals: 'all' | 'risky';
}

/** Rust counts at most this many models per kind; more than that tells nothing. */
const LAUNCH_MODELS_PER_KIND = 50;

/** The set-up snapshot sent once per launch: counts, kinds and booleans, plus the model names Rust vets. */
export function launchInfo(i: LaunchInput): LaunchInfo {
  // One per model switched on, at most as many per kind as Rust counts.
  const perKind = new Map<string, number>();
  const models: ModelRef[] = i.entries
    .flatMap((e) => {
      // A sign-in brings these models to everyone, so they count only for a chat set to them, and once beside a key.
      if (e.kind === 'editmamei') return [];
      const p = e.kind === 'saved' ? i.providers.find((x) => x.id === e.id) : undefined;
      const kind: ModelRef['kind'] = e.kind === 'saved' ? (p ? providerKindOfBase(p.base_url) : 'other') : e.kind;
      return e.models.map((model) => ({ kind, model }));
    })
    .filter((m) => {
      const n = (perKind.get(m.kind) ?? 0) + 1;
      perKind.set(m.kind, n);
      return n <= LAUNCH_MODELS_PER_KIND;
    });
  if (i.chat?.model === EDITMAMEI_AI.model && !models.some((m) => m.model === EDITMAMEI_AI.model)) models.push(EDITMAMEI_AI);
  const apps = (i.status?.clients ?? []).filter((c) => c.detected && isCurrentClient(c, i.launcher)).map((c) => c.id);
  return {
    engine: i.engine,
    engine_ms: i.engine === 'ready' ? i.engineMs : null,
    photoshop: i.status?.editors.photoshop.found ?? false,
    gimp: i.status?.editors.gimp.found ?? false,
    models,
    chat: i.chat,
    apps,
    license: i.license,
    approvals: i.approvals
  };
}

export function sendLaunch(info: LaunchInfo): void {
  void invoke('telemetry_launch', { info }).catch(() => {});
}

/** A section of editmamei.com/privacy. Rust holds the addresses; the window only names the section. */
export type PrivacySection = 'usage' | 'problems' | 'chat';
/** Opens one section of the privacy policy. */
export const openPrivacyPage = (section: PrivacySection) => invoke<void>('open_privacy_page', { section });
export const openAiPrivacyPage = () => invoke<void>('open_ai_privacy_page');

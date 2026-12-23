import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import {
  bump,
  chatTarget,
  countRun,
  engineOutcome,
  lastReplyError,
  launchInfo,
  providerErrorClass,
  providerKindOfBase,
  reportRun,
  runBumps,
  screenVisit,
  sendLaunch,
  type LaunchInput
} from '../src/lib/telemetry';
import { PROVIDER_PRESETS } from '../src/lib/chat/openai';
import type { ChatMsg } from '../src/lib/chat/types';
import type { StatusReport } from '../src/lib/cli';

beforeEach(() => invoke.mockClear());

describe('provider kind', () => {
  it('is the preset whose address the provider has, and other for anything else', () => {
    for (const p of PROVIDER_PRESETS) {
      // Editmamei AI has no kind of its own in the statistics: it counts as other (its use is known from its own ledger).
      expect(providerKindOfBase(p.baseUrl)).toBe(p.id === 'editmamei-ai' ? 'other' : p.id);
    }
    expect(providerKindOfBase('https://api.openai.com/v1/')).toBe('openai');
    expect(providerKindOfBase(' HTTPS://OPENROUTER.AI/api/v1 ')).toBe('openrouter');
    expect(providerKindOfBase('https://api.openai.com.evil.example/v1')).toBe('other');
    expect(providerKindOfBase('https://my-company.example/v1')).toBe('other');
    expect(providerKindOfBase('http://127.0.0.1:1234/v1')).toBe('other');
    expect(providerKindOfBase('')).toBe('other');
  });
});

describe('error class', () => {
  it.each([
    ['Anthropic did not accept the API key.', 'auth'],
    ['Acme did not accept the API key (status 401). Invalid.', 'auth'],
    ['Acme answered with status 403.', 'auth'],
    ['Anthropic says the rate limit was reached. Slow down.', 'rate_limit'],
    ['Acme says the rate limit was reached (status 429).', 'rate_limit'],
    ['The request to Anthropic could not be sent.', 'network'],
    ['Ollama did not answer. Is it running?', 'network'],
    ['Acme answered with status 503.', 'network'],
    ['The request timed out.', 'network'],
    ['Anthropic answered with status 400. The model refused this request.', 'refused'],
    ['Acme answered with status 400. Blocked by the safety filter.', 'refused'],
    ['Acme answered with status 500.', 'other'],
    ['Something odd happened.', 'other'],
    ['', 'other']
  ])('%s -> %s', (message, expected) => {
    expect(providerErrorClass(message)).toBe(expected);
  });
});

describe('chat target', () => {
  const s = { anthropicModel: 'claude-sonnet-5-5', ollamaModel: 'qwen3-vl:4b-instruct' };
  it('names the provider kind and model for each provider', () => {
    expect(chatTarget({ provider: 'anthropic', ...s })).toEqual({ kind: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(chatTarget({ provider: 'ollama', ...s })).toEqual({ kind: 'ollama', model: 'qwen3-vl:4b-instruct' });
    expect(chatTarget({ provider: 'openai-compatible', ...s }, { base_url: 'https://api.openai.com/v1', model: 'gpt-5' })).toEqual({
      kind: 'openai',
      model: 'gpt-5'
    });
    expect(chatTarget({ provider: 'openai-compatible', ...s }, { base_url: 'https://llm.corp.example/v1', model: 'acme-1' })).toEqual({
      kind: 'other',
      model: 'acme-1'
    });
    expect(chatTarget({ provider: 'openai-compatible', ...s })).toBeNull();
    // An account and a key count the same, so nothing here says who is signed in.
    expect(chatTarget({ provider: 'editmamei', ...s })).toEqual({ kind: 'other', model: 'editmamei-ai' });
  });

  it('never carries the provider address', () => {
    const t = chatTarget({ provider: 'openai-compatible', ...s }, { base_url: 'https://llm.corp.example/v1', model: 'm' });
    expect(JSON.stringify(t)).not.toContain('corp.example');
  });
});

describe('what a run added', () => {
  const history: ChatMsg[] = [
    { role: 'user', text: 'earlier' },
    { role: 'assistant', text: 'old', toolCalls: [] },
    { role: 'user', text: 'private question about my photos' },
    { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'ps_ping', args: {} }] },
    { role: 'tool', callId: '1', name: 'ps_ping', args: {}, text: 'C:\\secret\\file.psd', images: [], isError: false },
    { role: 'assistant', text: '', toolCalls: [], error: 'Acme says the rate limit was reached (status 429).' },
    { role: 'notice', text: 'Stopped.' }
  ];

  it('counts steps and tool calls after the run started', () => {
    expect(countRun(history, 2)).toEqual({ steps: 2, toolCalls: 1 });
    expect(countRun(history, history.length)).toEqual({ steps: 0, toolCalls: 0 });
  });

  it('finds the failed reply of this run only', () => {
    expect(lastReplyError(history, 2)).toContain('rate limit');
    expect(lastReplyError(history, 6)).toBeUndefined();
  });

  it('turns a finished run into counts with nothing of its text', () => {
    const bumps = runBumps({
      mode: 'plan',
      end: 'error',
      steps: 2,
      toolCalls: 1,
      panels: 1,
      target: { kind: 'openai', model: 'gpt-5' },
      errorMessage: 'Acme says the rate limit was reached (status 429). secret detail'
    });
    expect(bumps.map((b) => b.name)).toEqual([
      'chat_runs',
      'runs_plan',
      'end_error',
      'chat_steps',
      'chat_tool_calls',
      'panels_shown',
      'model_runs',
      'model_steps',
      'model_errors',
      'provider_error'
    ]);
    expect(bumps.find((b) => b.name === 'provider_error')).toEqual({ name: 'provider_error', kind: 'openai', key: 'rate_limit' });
    expect(bumps.find((b) => b.name === 'chat_steps')?.n).toBe(2);
    expect(JSON.stringify(bumps)).not.toContain('secret');
  });

  it.each([
    ['done', 'end_done'],
    ['stopped', 'end_user_stopped'],
    ['step_limit', 'end_step_limit'],
    ['stuck', 'end_stuck'],
    ['error', 'end_error']
  ] as const)('maps the end %s to %s', (end, counter) => {
    const names = runBumps({ mode: 'edit', end, steps: 0, toolCalls: 0, panels: 0, target: null }).map((b) => b.name);
    expect(names).toEqual(['chat_runs', 'runs_edit', counter]);
  });

  it('an error without a message counts no provider error', () => {
    const names = runBumps({ mode: 'edit', end: 'error', steps: 1, toolCalls: 0, panels: 0, target: { kind: 'ollama', model: 'llama3' } }).map(
      (b) => b.name
    );
    expect(names).not.toContain('provider_error');
    expect(names).not.toContain('model_errors');
    expect(names).toContain('model_runs');
  });
});

describe('engine outcome', () => {
  it('is ready, timed out or failed', () => {
    expect(engineOutcome('ready', '')).toBe('ready');
    expect(engineOutcome('error', 'Request timed out')).toBe('timed_out');
    expect(engineOutcome('error', 'The engine process exited.')).toBe('failed');
    expect(engineOutcome('error', '')).toBe('failed');
  });
});

describe('launch snapshot', () => {
  const client = (id: StatusReport['clients'][number]['id'], over: Partial<StatusReport['clients'][number]> = {}) => ({
    id,
    name: id,
    detected: true,
    registered: true,
    entry: 'desktop-launcher' as const,
    command: 'C:\\Apps\\editmamei-engine.exe',
    ...over
  });
  const status = {
    clients: [
      client('claude_desktop'),
      client('claude_code', { command: 'C:\\Other\\engine.exe', entry: 'other' }),
      client('cursor', { detected: false }),
      client('codex', { entry: 'none', command: undefined })
    ],
    editors: { photoshop: { found: true, path: 'C:\\Program Files\\Adobe\\Photoshop.exe' }, gimp: { found: false } }
  } as unknown as StatusReport;
  const base: LaunchInput = {
    engine: 'ready',
    engineMs: 3200,
    status,
    launcher: 'C:\\Apps\\editmamei-engine.exe',
    license: true,
    entries: [
      { value: 'ollama', kind: 'ollama', name: 'Ollama', models: ['qwen3-vl:4b-instruct'], status: '', ok: true },
      { value: 'anthropic', kind: 'anthropic', name: 'Anthropic', models: ['claude-sonnet-5-5'], status: '', ok: true },
      { value: 'saved:a', kind: 'saved', id: 'a', name: 'Acme', models: ['acme-1'], status: '', ok: true },
      { value: 'saved:b', kind: 'saved', id: 'b', name: 'OpenAI', models: ['gpt-5', 'gpt-5-mini'], status: '', ok: true }
    ],
    providers: [
      { id: 'a', base_url: 'https://llm.corp.example/v1' },
      { id: 'b', base_url: 'https://api.openai.com/v1' }
    ],
    chat: { kind: 'ollama', model: 'qwen3-vl:4b-instruct' },
    approvals: 'risky'
  };

  it('holds kinds, booleans and the apps switched to this app', () => {
    const info = launchInfo(base);
    expect(info.models).toEqual([
      { kind: 'ollama', model: 'qwen3-vl:4b-instruct' },
      { kind: 'anthropic', model: 'claude-sonnet-5-5' },
      { kind: 'other', model: 'acme-1' },
      { kind: 'openai', model: 'gpt-5' },
      { kind: 'openai', model: 'gpt-5-mini' }
    ]);
    expect(info.apps).toEqual(['claude_desktop']);
    expect(info).toMatchObject({ engine: 'ready', engine_ms: 3200, photoshop: true, gimp: false, license: true, approvals: 'risky' });
    expect(info.chat).toEqual({ kind: 'ollama', model: 'qwen3-vl:4b-instruct' });
  });

  it('counts Editmamei AI once, and only for a chat set to it, so a sign-in by itself does not show', () => {
    const signedIn = { value: 'editmamei', kind: 'editmamei' as const, name: 'Editmamei AI', models: ['inkling', 'haiku'], status: '', ok: true };
    const key = { value: 'saved:c', kind: 'saved' as const, id: 'c', name: 'Editmamei AI', models: ['editmamei-ai'], status: '', ok: true };
    const ai = { kind: 'other' as const, model: 'editmamei-ai' };
    const count = (entries: LaunchInput['entries'], chat: LaunchInput['chat']) =>
      launchInfo({ ...base, entries, chat, providers: [{ id: 'c', base_url: 'https://ai.editmamei.com/v1' }] }).models;
    expect(count([signedIn], null)).toEqual([]);
    expect(count([signedIn], ai)).toEqual([ai]);
    expect(count([key], ai)).toEqual([ai]);
    expect(count([signedIn, key], ai)).toEqual([ai]);
  });

  it('sends at most 50 models of each kind', () => {
    const many = Array.from({ length: 60 }, (_, i) => `m${i}`);
    const info = launchInfo({
      ...base,
      entries: [
        { value: 'ollama', kind: 'ollama', name: 'Ollama', models: many, status: '', ok: true },
        { value: 'anthropic', kind: 'anthropic', name: 'Anthropic', models: ['claude-sonnet-5-5'], status: '', ok: true }
      ]
    });
    expect(info.models.filter((m) => m.kind === 'ollama')).toHaveLength(50);
    expect(info.models.filter((m) => m.kind === 'anthropic')).toHaveLength(1);
  });

  it('carries no address, path or provider name', () => {
    const text = JSON.stringify(launchInfo(base));
    for (const secret of ['corp.example', 'Program Files', 'Acme', 'C:\\']) expect(text).not.toContain(secret);
  });

  it('knows nothing when the status could not be read, and no start time unless the engine is ready', () => {
    const info = launchInfo({ ...base, status: null, engine: 'failed' });
    expect(info).toMatchObject({ photoshop: false, gimp: false, apps: [], engine_ms: null });
  });
});

describe('what is sent to Rust', () => {
  it('bump, screens and the snapshot go through the three commands and never throw', () => {
    bump({ name: 'chat_runs' });
    bump({ name: 'model_runs', kind: 'ollama', key: 'llama3', n: 2 });
    screenVisit('chat');
    sendLaunch(
      launchInfo({ engine: 'failed', engineMs: null, status: null, launcher: '', license: false, entries: [], providers: [], chat: null, approvals: 'all' })
    );
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['telemetry_bump', 'telemetry_bump', 'telemetry_screen', 'telemetry_launch']);
    expect(invoke.mock.calls[1][1]).toEqual({ name: 'model_runs', kind: 'ollama', key: 'llama3', n: 2 });
    invoke.mockRejectedValueOnce('nope');
    expect(() => bump({ name: 'chat_runs' })).not.toThrow();
  });

  it('reportRun sends one bump per count', () => {
    const facts = { mode: 'edit', end: 'done', steps: 3, toolCalls: 2, panels: 0, target: { kind: 'anthropic', model: 'claude-sonnet-5-5' } } as const;
    reportRun(facts);
    expect(invoke.mock.calls.length).toBe(runBumps(facts).length);
  });
});

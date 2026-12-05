// F38: Editmamei AI is shown as Coming soon to new users; a saved one keeps working; every other provider is unchanged.
import { describe, expect, it } from 'vitest';
import { EDITMAMEI_AI_OPEN, KINDS, kindState, kindsInOrder, type KindContext } from '../src/lib/chat/kinds';
import { EDITMAMEI_AI_BASE } from '../src/lib/chat/openai';

const none: KindContext = { ollamaAdded: false, anthropicKey: false, providers: [] };
const withAi: KindContext = { ...none, providers: [{ base_url: EDITMAMEI_AI_BASE }] };

describe('Editmamei AI in Add an AI provider', () => {
  it('is not offered yet', () => {
    expect(EDITMAMEI_AI_OPEN).toBe(false);
  });

  it('shows Coming soon with nothing saved, so its form cannot open', () => {
    expect(kindState('editmamei-ai', none)).toBe('soon');
    const row = kindsInOrder(none).find((k) => k.id === 'editmamei-ai');
    expect(row?.hint).toBe('Coming soon');
    // Not offered, and listed after everything that can be added.
    expect(kindsInOrder(none).at(-1)?.id).toBe('editmamei-ai');
  });

  it('a saved one stays as it is: listed as added, never as Coming soon', () => {
    expect(kindState('editmamei-ai', withAi)).toBe('added');
    expect(kindState('editmamei-ai', { ...none, providers: [{ base_url: `${EDITMAMEI_AI_BASE}/` }] })).toBe('added');
    expect(kindsInOrder(withAi).find((k) => k.id === 'editmamei-ai')?.hint).toBe('Already added');
  });

  it('removing the saved one brings Coming soon back', () => {
    const after: KindContext = { ...withAi, providers: withAi.providers.filter((p) => p.base_url !== EDITMAMEI_AI_BASE) };
    expect(kindState('editmamei-ai', after)).toBe('soon');
  });

  it('a look-alike address is not Editmamei AI', () => {
    expect(kindState('editmamei-ai', { ...none, providers: [{ base_url: `${EDITMAMEI_AI_BASE}.evil.example` }] })).toBe('soon');
  });

  it('opens normally once it is offered', () => {
    expect(kindState('editmamei-ai', none, true)).toBe('open');
    expect(kindsInOrder(none, true)[0].id).toBe('editmamei-ai');
  });
});

describe('the other providers', () => {
  it('all stay open with nothing saved, in their usual order, Anthropic among several', () => {
    const rows = kindsInOrder(none).filter((k) => k.id !== 'editmamei-ai');
    expect(rows.map((k) => k.id)).toEqual(['ollama', 'anthropic', 'openai', 'gemini', 'openrouter', 'other']);
    for (const k of rows) expect(k.state).toBe('open');
    expect(rows.find((k) => k.id === 'other')?.hint).toBe('Any service that speaks the OpenAI API');
  });

  it('show Already added for a saved Ollama or Anthropic key, as before', () => {
    const c = { ...none, ollamaAdded: true, anthropicKey: true };
    expect(kindState('ollama', c)).toBe('added');
    expect(kindState('anthropic', c)).toBe('added');
    expect(kindState('openai', c)).toBe('open');
  });

  it('every listed provider has a state', () => {
    for (const k of KINDS) expect(['open', 'added', 'soon']).toContain(kindState(k.id, none));
  });
});

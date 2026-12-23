// The providers under "Add an AI provider". Editmamei AI comes with the sign-in, so it is there once someone is signed in.
import { describe, expect, it } from 'vitest';
import { KINDS, kindState, kindsInOrder, type KindContext } from '../src/lib/chat/kinds';

const none: KindContext = { signedIn: false, ollamaAdded: false, anthropicKey: false };

describe('Add an AI provider', () => {
  it('offers Editmamei AI first, with no key to paste', () => {
    const [first] = kindsInOrder(none);
    expect(first).toMatchObject({ id: 'editmamei-ai', state: 'open' });
    expect(first.hint).toContain('No key to paste');
  });

  it('shows Editmamei AI as added once signed in, and offers it again after signing out', () => {
    expect(kindsInOrder({ ...none, signedIn: true })[0]).toMatchObject({ state: 'added', hint: 'Already added' });
    expect(kindState('editmamei-ai', none)).toBe('open');
  });

  it('keeps every other provider open with nothing saved, in their usual order', () => {
    const rows = kindsInOrder(none);
    expect(rows.map((k) => k.id)).toEqual(['editmamei-ai', 'ollama', 'anthropic', 'openai', 'gemini', 'openrouter', 'other']);
    for (const k of rows) expect(k.state).toBe('open');
    expect(rows.at(-1)?.hint).toBe('Any service that speaks the OpenAI API');
  });

  it('shows Already added for a saved Ollama or Anthropic key, whether or not someone is signed in', () => {
    for (const signedIn of [false, true]) {
      const c = { signedIn, ollamaAdded: true, anthropicKey: true };
      expect(kindState('ollama', c)).toBe('added');
      expect(kindState('anthropic', c)).toBe('added');
      expect(kindState('openai', c)).toBe('open');
    }
  });

  it('has a state for every listed provider', () => {
    for (const k of KINDS) expect(['open', 'added']).toContain(kindState(k.id, none));
  });
});

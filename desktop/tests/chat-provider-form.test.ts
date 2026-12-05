// F12, F17, F18: every provider form follows one set of rules, and models are shown by name.
import { describe, expect, it } from 'vitest';
import { modelLabel } from '../src/lib/chat/models';
import { canListModels, destinationNote, keyRequiredFor, saveBlocker } from '../src/lib/chat/providerForm';

describe('modelLabel', () => {
  it.each([
    ['editmamei-ai', 'Editmamei AI'],
    ['qwen3-vl:4b-instruct', 'Qwen3 VL 4B Instruct'],
    ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
    ['claude-3-5-haiku', 'Claude 3.5 Haiku'],
    ['gpt-5.2', 'GPT-5.2'],
    ['gpt-oss:20b', 'GPT-OSS 20B'],
    ['gpt-4o-mini', 'GPT-4o Mini'],
    ['o3-mini', 'o3 Mini'],
    ['gemini-2.5-flash', 'Gemini 2.5 Flash'],
    ['llama3.2:latest', 'Llama3.2'],
    ['gemma3n:e4b', 'Gemma3n E4B'],
    ['openai/gpt-5', 'GPT-5'],
    ['models/gemini-2.5-pro', 'Gemini 2.5 Pro']
  ])('%s reads as %s', (id, label) => {
    expect(modelLabel(id)).toBe(label);
  });

  it("prefers the provider's own name, and never returns an empty label", () => {
    expect(modelLabel('claude-x-1', 'Claude X')).toBe('Claude X');
    expect(modelLabel('abc', 'abc')).toBe('Abc');
    expect(modelLabel('abc', '  ')).toBe('Abc');
    expect(modelLabel('---')).toBe('---');
  });
});

describe('saveBlocker: the same rules for every provider form', () => {
  const ok = { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyRequired: true, keyTyped: true, keySaved: false, models: 1 };

  it('lets a complete form save', () => {
    expect(saveBlocker(ok)).toBe('');
    expect(saveBlocker({ ...ok, keyTyped: false, keySaved: true })).toBe('');
  });

  it('needs a key where one is needed', () => {
    expect(saveBlocker({ ...ok, keyTyped: false })).toBe('Paste your API key to save.');
    expect(saveBlocker({ ...ok, keyTyped: false, keyRequired: false })).toBe('');
  });

  it('needs at least one model (nothing is ticked for the person)', () => {
    expect(saveBlocker({ ...ok, models: 0 })).toBe('Tick at least one model to save.');
  });

  it('needs a name and an address where the form has them', () => {
    expect(saveBlocker({ ...ok, name: ' ' })).toBe('Give it a name to save.');
    expect(saveBlocker({ ...ok, baseUrl: '' })).toBe('Enter the address to save.');
    // Anthropic and Ollama have neither field.
    expect(saveBlocker({ keyRequired: true, keyTyped: true, keySaved: false, models: 1 })).toBe('');
  });

  it('shows the model list once the connection is complete, before any model is ticked', () => {
    expect(canListModels({ keyRequired: true, keyTyped: true, keySaved: false })).toBe(true);
    expect(canListModels({ keyRequired: true, keyTyped: false, keySaved: false })).toBe(false);
    expect(canListModels({ name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', keyRequired: false, keyTyped: false, keySaved: false })).toBe(true);
  });

  it('needs no key only for an address on this computer', () => {
    expect(keyRequiredFor('http://localhost:1234/v1')).toBe(false);
    expect(keyRequiredFor('http://127.0.0.1:9/v1')).toBe(false);
    expect(keyRequiredFor('https://openrouter.ai/api/v1')).toBe(true);
    expect(keyRequiredFor('not an address')).toBe(true);
  });
});

describe('destinationNote: a neutral line naming where the chat goes', () => {
  it('names the host, and the service when given', () => {
    expect(destinationNote('https://openrouter.ai/api/v1')).toBe(
      'Your conversation, and the images the tools return, go from this computer to openrouter.ai.'
    );
    expect(destinationNote('https://api.anthropic.com', 'Anthropic')).toContain('to Anthropic (api.anthropic.com).');
  });

  it('says the conversation stays on this computer for a local address', () => {
    expect(destinationNote('http://127.0.0.1:11434')).toBe('Runs on this computer: your conversation stays on it.');
  });

  it('never refers to a field the person may not see', () => {
    expect(destinationNote('')).toContain('the address you enter');
    expect(destinationNote('https://x.example/v1')).not.toMatch(/above/);
  });
});

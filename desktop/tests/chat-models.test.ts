import { describe, expect, it } from 'vitest';
import { choiceValue, configuredModels, isConfigured, type ModelsInput } from '../src/lib/chat/models';
import { parseSettings } from '../src/lib/chat/settings.svelte';

const base: ModelsInput = {
  ollamaAdded: false,
  ollamaModel: '',
  ollamaLoaded: true,
  ollamaError: '',
  ollamaModelCount: 0,
  keySet: false,
  anthropicModel: 'claude-sonnet-5-5',
  providers: [],
  providerKeys: {}
};

const saved = (id: string, name: string, base_url: string, model = 'm') => ({
  id,
  kind: 'openai-compatible' as const,
  name,
  base_url,
  model,
  sends_images: true,
  api: 'auto' as const,
  reasoning: 'default' as const
});

describe('configuredModels', () => {
  it('is empty when nothing is set up', () => {
    expect(configuredModels(base)).toEqual([]);
  });

  it('lists Ollama only once added, then Anthropic with a key, then saved providers', () => {
    const list = configuredModels({
      ...base,
      ollamaAdded: true,
      ollamaModel: 'qwen3-vl:4b-instruct',
      ollamaModelCount: 2,
      keySet: true,
      providers: [saved('a'.repeat(16), 'OpenRouter', 'https://openrouter.ai/api/v1', 'x/y')],
      providerKeys: { ['a'.repeat(16)]: true }
    });
    expect(list.map((e) => e.value)).toEqual(['ollama', 'anthropic', `saved:${'a'.repeat(16)}`]);
    expect(list.map((e) => e.label)).toEqual([
      'Ollama · qwen3-vl:4b-instruct',
      'Anthropic · claude-sonnet-5-5',
      'OpenRouter · x/y'
    ]);
    expect(list.map((e) => e.status)).toEqual(['Ollama is running', 'Key saved', 'Key saved']);
  });

  it('does not list Anthropic without a key', () => {
    expect(configuredModels({ ...base, ollamaAdded: true }).some((e) => e.kind === 'anthropic')).toBe(false);
  });

  it('describes Ollama problems', () => {
    const one = (o: Partial<ModelsInput>) => configuredModels({ ...base, ollamaAdded: true, ...o })[0];
    expect(one({ ollamaLoaded: false }).status).toBe('Checking Ollama...');
    expect(one({ ollamaError: 'Ollama is not running.' })).toMatchObject({ status: 'Ollama is not running.', ok: false });
    expect(one({}).status).toBe('Ollama is running, but has no models yet');
  });

  it('asks for a key only where one is needed', () => {
    const remote = saved('b'.repeat(16), 'OpenAI', 'https://api.openai.com/v1');
    const local = saved('c'.repeat(16), 'LM Studio', 'http://127.0.0.1:1234/v1');
    const [r, l] = configuredModels({ ...base, providers: [remote, local] });
    expect(r).toMatchObject({ status: 'Add a key', ok: false });
    expect(l).toMatchObject({ status: 'No key needed', ok: true });
  });

  it('knows whether a choice is configured and never swaps it', () => {
    const list = configuredModels({ ...base, ollamaAdded: true });
    expect(isConfigured(list, choiceValue('ollama', ''))).toBe(true);
    expect(isConfigured(list, choiceValue('anthropic', ''))).toBe(false);
    expect(isConfigured(list, choiceValue('openai-compatible', 'd'.repeat(16)))).toBe(false);
    expect(isConfigured([], choiceValue('ollama', ''))).toBe(false);
  });
});

describe('ollamaAdded migration', () => {
  it('is false with nothing stored', () => {
    expect(parseSettings(null).ollamaAdded).toBe(false);
  });

  it('is true for stored settings that chose Ollama or one of its models', () => {
    expect(parseSettings(JSON.stringify({ provider: 'ollama' })).ollamaAdded).toBe(true);
    expect(parseSettings(JSON.stringify({ provider: 'anthropic', ollamaModel: 'qwen3:4b' })).ollamaAdded).toBe(true);
  });

  it('is false for stored settings that never touched Ollama', () => {
    expect(parseSettings(JSON.stringify({ provider: 'anthropic' })).ollamaAdded).toBe(false);
    expect(parseSettings(JSON.stringify({ approvals: 'risky' })).ollamaAdded).toBe(false);
  });

  it('keeps an explicit value over the migration', () => {
    expect(parseSettings(JSON.stringify({ provider: 'ollama', ollamaModel: 'x', ollamaAdded: false })).ollamaAdded).toBe(false);
    expect(parseSettings(JSON.stringify({ ollamaAdded: true })).ollamaAdded).toBe(true);
  });
});

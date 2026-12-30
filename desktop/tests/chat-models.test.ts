import { describe, expect, it } from 'vitest';
import {
  choiceValue,
  configuredModels,
  effectiveInfo,
  infoChips,
  isConfigured,
  modelChoices,
  modelLabel,
  newProviderModel,
  parseChoice,
  pickModel,
  resolveSavedModel,
  withReported,
  type ModelsInput,
} from '../src/lib/chat/models';
import { parseSettings } from '../src/lib/chat/settings.svelte';
import type { SavedProvider } from '../src/lib/chat/openai';
import { MENU } from './account-list';

const base: ModelsInput = {
  signedIn: false,
  accountModels: MENU.models,
  ollamaAdded: false,
  ollamaChosen: [],
  ollamaLoaded: true,
  ollamaError: '',
  ollamaModelCount: 0,
  keySet: false,
  anthropicChosen: ['claude-sonnet-5-5'],
  providers: [],
  providerKeys: {},
};

const saved = (
  id: string,
  name: string,
  base_url: string,
  models: string[] = ['m']
): SavedProvider => ({
  id,
  kind: 'openai-compatible',
  name,
  base_url,
  model: models[0] ?? '',
  sends_images: true,
  api: 'auto',
  reasoning: 'default',
  models: models.map((m) => newProviderModel(m)),
});

const A = 'a'.repeat(16);

describe('configuredModels', () => {
  it('is empty when nothing is set up', () => {
    expect(configuredModels(base)).toEqual([]);
  });

  it('lists Ollama only once added, then Anthropic with a key, then saved providers, each with its switched-on models', () => {
    const list = configuredModels({
      ...base,
      ollamaAdded: true,
      ollamaChosen: ['qwen3-vl:4b-instruct'],
      ollamaModelCount: 2,
      keySet: true,
      providers: [saved(A, 'OpenRouter', 'https://openrouter.ai/api/v1', ['x/y', 'x/z'])],
      providerKeys: { [A]: true },
    });
    expect(list.map((e) => e.value)).toEqual(['ollama', 'anthropic', `saved:${A}`]);
    expect(list.map((e) => e.models)).toEqual([
      ['qwen3-vl:4b-instruct'],
      ['claude-sonnet-5-5'],
      ['x/y', 'x/z'],
    ]);
    expect(list.map((e) => e.status)).toEqual(['Ollama is running', 'Key saved', 'Key saved']);
  });

  it('does not list Anthropic without a key', () => {
    expect(
      configuredModels({ ...base, ollamaAdded: true }).some((e) => e.kind === 'anthropic')
    ).toBe(false);
  });

  it('describes Ollama problems', () => {
    const one = (o: Partial<ModelsInput>) =>
      configuredModels({ ...base, ollamaAdded: true, ...o })[0];
    expect(one({ ollamaLoaded: false }).status).toBe('Checking Ollama...');
    expect(one({ ollamaError: 'Ollama is not running.' })).toMatchObject({
      status: 'Ollama is not running.',
      ok: false,
    });
    expect(one({}).status).toBe('Ollama is running, but has no models yet');
  });

  it('asks for a key only where one is needed', () => {
    const remote = saved('b'.repeat(16), 'OpenAI', 'https://api.openai.com/v1');
    const local = saved('c'.repeat(16), 'LM Studio', 'http://127.0.0.1:1234/v1');
    const [r, l] = configuredModels({ ...base, providers: [remote, local] });
    expect(r).toMatchObject({ status: 'Add a key', ok: false });
    expect(l).toMatchObject({ status: 'No key needed', ok: true });
  });
});

describe('the chat model menu', () => {
  const entries = configuredModels({
    ...base,
    ollamaAdded: true,
    ollamaChosen: ['llama3', 'qwen3'],
    ollamaModelCount: 2,
    keySet: true,
    anthropicChosen: ['claude-sonnet-5-5', 'claude-opus-5-5'],
    providers: [saved(A, 'Gateway', 'https://llm.example/v1', ['team/model:v1', 'other'])],
    providerKeys: { [A]: true },
  });
  const choices = modelChoices(entries);

  it('lists every switched-on model, grouped under its provider, in card order', () => {
    expect(choices.map((c) => [c.group, c.model])).toEqual([
      ['Ollama', 'llama3'],
      ['Ollama', 'qwen3'],
      ['Anthropic', 'claude-sonnet-5-5'],
      ['Anthropic', 'claude-opus-5-5'],
      ['Gateway', 'team/model:v1'],
      ['Gateway', 'other'],
    ]);
    expect(choices[4]).toMatchObject({ value: `saved:${A}:team/model:v1`, provider: `saved:${A}` });
  });

  it('knows whether a choice is switched on and never swaps it', () => {
    expect(isConfigured(choices, choiceValue('ollama', '', 'qwen3'))).toBe(true);
    expect(isConfigured(choices, choiceValue('ollama', '', 'mistral'))).toBe(false);
    expect(isConfigured(choices, choiceValue('openai-compatible', A, 'other'))).toBe(true);
    expect(isConfigured(choices, choiceValue('openai-compatible', 'd'.repeat(16), 'other'))).toBe(
      false
    );
    expect(isConfigured([], choiceValue('ollama', '', 'qwen3'))).toBe(false);
  });

  it('reads a picker value back, model colons and all', () => {
    expect(parseChoice(`saved:${A}:team/model:v1`)).toEqual({
      kind: 'saved',
      id: A,
      model: 'team/model:v1',
    });
    expect(parseChoice(`saved:${A}`)).toEqual({ kind: 'saved', id: A });
    expect(parseChoice('ollama:qwen3:4b')).toEqual({ kind: 'ollama', model: 'qwen3:4b' });
    expect(parseChoice('anthropic')).toEqual({ kind: 'anthropic' });
    // An id written in capitals (a hand-edited file Rust accepts) still reads.
    expect(parseChoice(`saved:${'A'.repeat(16)}:m`)).toEqual({
      kind: 'saved',
      id: 'A'.repeat(16),
      model: 'm',
    });
    for (const bad of ['', 'saved:xyz:m', 'saved:' + 'G'.repeat(16), 'openai:gpt', 'ollama:'])
      expect(parseChoice(bad)).toBeNull();
  });
});

describe('which model the chat uses', () => {
  const models = ['team/model:v1', 'other'].map((m) => newProviderModel(m));

  it('a named model is used as named', () => {
    expect(pickModel('qwen3', 'llama3', ['llama3', 'qwen3'])).toBe('qwen3');
  });

  it('a provider alone keeps the current model while it is switched on, else takes the first', () => {
    expect(pickModel(undefined, 'qwen3', ['llama3', 'qwen3'])).toBe('qwen3');
    expect(pickModel(undefined, 'gone', ['llama3', 'qwen3'])).toBe('llama3');
    expect(pickModel(undefined, 'gone', [])).toBe('gone');
  });

  it("a saved provider's chosen model, else its first, else none", () => {
    expect(resolveSavedModel(models, 'other')?.id).toBe('other');
    expect(resolveSavedModel(models, 'switched-off')?.id).toBe('team/model:v1');
    expect(resolveSavedModel(models, '')?.id).toBe('team/model:v1');
    expect(resolveSavedModel([], 'other')).toBeUndefined();
    expect(resolveSavedModel(undefined, 'other')).toBeUndefined();
  });

  it('what the chat resolves to is always one of the menu choices, for every kind of provider', () => {
    const entries = configuredModels({
      ...base,
      ollamaAdded: true,
      ollamaChosen: ['llama3', 'qwen3'],
      ollamaModelCount: 2,
      keySet: true,
      anthropicChosen: ['claude-sonnet-5-5'],
      providers: [saved(A, 'Gateway', 'https://llm.example/v1', ['team/model:v1', 'other'])],
      providerKeys: { [A]: true },
    });
    const choices = modelChoices(entries);
    const ollama = pickModel(undefined, 'gone', ['llama3', 'qwen3']);
    expect(isConfigured(choices, choiceValue('ollama', '', ollama))).toBe(true);
    const anthropic = pickModel(undefined, 'claude-old', ['claude-sonnet-5-5']);
    expect(isConfigured(choices, choiceValue('anthropic', '', anthropic))).toBe(true);
    const m = resolveSavedModel(
      saved(A, 'Gateway', 'https://llm.example/v1', ['team/model:v1', 'other']).models,
      'gone'
    );
    expect(isConfigured(choices, choiceValue('openai-compatible', A, m!.id))).toBe(true);
    // A value the menu holds reads back to the same provider and model.
    for (const c of choices) {
      const parsed = parseChoice(c.value)!;
      const kind = parsed.kind === 'saved' ? 'openai-compatible' : parsed.kind;
      expect(choiceValue(kind, 'id' in parsed ? (parsed.id ?? '') : '', parsed.model!)).toBe(c.value);
    }
  });
});

describe('Editmamei AI on the account', () => {
  it('is there once signed in, first, with its models', () => {
    expect(configuredModels(base)).toEqual([]);
    const choices = modelChoices(configuredModels({ ...base, signedIn: true, keySet: true }));
    expect(choices.slice(0, 3).map((c) => [c.value, c.group, c.label])).toEqual([
      ['editmamei:inkling', 'Editmamei AI', 'Inkling'],
      ['editmamei:haiku', 'Editmamei AI', 'Claude Haiku'],
      ['editmamei:luna', 'Editmamei AI', 'GPT-6 Luna'],
    ]);
    expect(choices).toHaveLength(4);
  });

  it('reads its picker values back, and only for models it has', () => {
    expect(parseChoice('editmamei:haiku')).toEqual({ kind: 'editmamei', model: 'haiku' });
    expect(parseChoice('editmamei:luna')).toEqual({ kind: 'editmamei', model: 'luna' });
    // One this app has not heard of is a choice too: the list says whether it can be used.
    expect(parseChoice('editmamei:nova')).toEqual({ kind: 'editmamei', model: 'nova' });
    for (const odd of ['editmamei:', 'editmamei:No Id', 'editmamei:a-b']) expect(parseChoice(odd)).toBeNull();
    expect(parseChoice('editmamei')).toBeNull();
  });

  it('is kept in the settings, with a model it has', () => {
    const kept = parseSettings(JSON.stringify({ provider: 'editmamei', editmameiModel: 'haiku' }));
    expect(kept).toMatchObject({ provider: 'editmamei', editmameiModel: 'haiku' });
    for (const odd of ['No Id', 7, null]) expect(parseSettings(JSON.stringify({ editmameiModel: odd })).editmameiModel).toBe('');
  });
});

describe('what is known about a model', () => {
  it("takes the person's own settings over what the provider reported", () => {
    const m = {
      ...newProviderModel('x', { context_window: 128000, tools: true, images: true }),
      own: { images: false, max_output: 8000 },
    };
    expect(effectiveInfo(m)).toEqual({
      context_window: 128000,
      tools: true,
      images: false,
      max_output: 8000,
    });
    expect(effectiveInfo(undefined)).toEqual({});
  });

  it('labels it in short words', () => {
    expect(
      infoChips({
        context_window: 200000,
        max_output: 64000,
        tools: true,
        images: false,
        reasoning: true,
      })
    ).toEqual(['200k context', '64k output', 'tools', 'no images', 'reasoning']);
    expect(infoChips({})).toEqual([]);
  });

  it('a fresh model list updates what was reported and keeps the own settings', () => {
    const m = { ...newProviderModel('x', { tools: false }), own: { tools: true } };
    const [after] = withReported([m], [{ id: 'x', info: { tools: false, context_window: 32000 } }]);
    expect(after.reported).toEqual({ tools: false, context_window: 32000 });
    expect(after.own).toEqual({ tools: true });
    expect(withReported([m], [])).toEqual([m]);
  });
});

describe('working folder', () => {
  it('keeps a full-path working folder and drops anything else', () => {
    expect(parseSettings(JSON.stringify({ workFolder: ' /Users/me/Work ' })).workFolder).toBe('/Users/me/Work');
    expect(parseSettings(JSON.stringify({ workFolder: 'relative' })).workFolder).toBe('');
    expect(parseSettings(JSON.stringify({ workFolder: '\\\\server\\share\\x' })).workFolder).toBe('');
    expect(parseSettings(null).workFolder).toBe('');
  });

  it('drops the Focused/All choice older versions saved (tools now load by family)', () => {
    expect('toolsModes' in parseSettings(JSON.stringify({ toolsModes: { ollama: 'all' } }))).toBe(false);
  });
});

describe('switched-on model migration', () => {
  it('switches on the one model each had in use', () => {
    const s = parseSettings(
      JSON.stringify({ ollamaModel: 'qwen3:4b', anthropicModel: 'claude-opus-5-5' })
    );
    expect(s.ollamaChosen).toEqual(['qwen3:4b']);
    expect(s.anthropicChosen).toEqual(['claude-opus-5-5']);
    expect(parseSettings(null).ollamaChosen).toEqual([]);
  });

  it('never shares the default lists between loads', () => {
    const a = parseSettings(null);
    a.anthropicChosen.push('x');
    a.ollamaChosen.push('y');
    expect(parseSettings(null).anthropicChosen).toEqual(['claude-sonnet-5-5']);
    expect(parseSettings(null).ollamaChosen).toEqual([]);
  });

  it('keeps stored lists, cleaned', () => {
    const s = parseSettings(
      JSON.stringify({
        ollamaChosen: ['a', 'a', ' b ', 3, '', 'x'.repeat(300)],
        anthropicChosen: [],
      })
    );
    expect(s.ollamaChosen).toEqual(['a', 'b']);
    expect(s.anthropicChosen).toEqual([]);
  });
});

describe('ollamaAdded migration', () => {
  it('is false with nothing stored', () => {
    expect(parseSettings(null).ollamaAdded).toBe(false);
  });

  it('is true for stored settings that chose Ollama or one of its models', () => {
    expect(parseSettings(JSON.stringify({ provider: 'ollama' })).ollamaAdded).toBe(true);
    expect(
      parseSettings(JSON.stringify({ provider: 'anthropic', ollamaModel: 'qwen3:4b' })).ollamaAdded
    ).toBe(true);
  });

  it('is false for stored settings that never touched Ollama', () => {
    expect(parseSettings(JSON.stringify({ provider: 'anthropic' })).ollamaAdded).toBe(false);
    expect(parseSettings(JSON.stringify({ approvals: 'risky' })).ollamaAdded).toBe(false);
  });

  it('keeps an explicit value over the migration', () => {
    expect(
      parseSettings(JSON.stringify({ provider: 'ollama', ollamaModel: 'x', ollamaAdded: false }))
        .ollamaAdded
    ).toBe(false);
    expect(parseSettings(JSON.stringify({ ollamaAdded: true })).ollamaAdded).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import {
  EDITMAMEI_AI_MAX_IMAGES,
  PROVIDER_PRESETS,
  balanceLabel,
  imageBudget,
  isEditmameiAiBase,
  toOpenAIMessages
} from '../src/lib/chat/openai';
import type { ChatMsg } from '../src/lib/chat/types';
import { DEFAULT_SETTINGS, parseSettings } from '../src/lib/chat/settings.svelte';
import { HOSTED_DESCRIPTION_CHARS, LOCAL_DESCRIPTION_CHARS, toolSpecsForView, toolView } from '../src/lib/chat/tools';

describe('Editmamei AI preset', () => {
  it('is first and fills in the model and images', () => {
    const [first] = PROVIDER_PRESETS;
    expect(first).toMatchObject({ id: 'editmamei-ai', name: 'Editmamei AI', baseUrl: 'https://ai.editmamei.com/v1', model: 'editmamei-ai', sendsImages: true });
    expect(PROVIDER_PRESETS.slice(1).every((p) => p.model === undefined)).toBe(true);
  });
  it('is recognized by its exact address only', () => {
    expect(isEditmameiAiBase('https://ai.editmamei.com/v1')).toBe(true);
    expect(isEditmameiAiBase('https://ai.editmamei.com/v1/')).toBe(true);
    expect(isEditmameiAiBase('https://ai.editmamei.com.evil.example/v1')).toBe(false);
    expect(isEditmameiAiBase('http://ai.editmamei.com/v1')).toBe(false);
    expect(isEditmameiAiBase('https://api.openai.com/v1')).toBe(false);
  });
});

describe('tool view', () => {
  const long = 'x'.repeat(2000);
  const tool = { name: 't', description: long, inputSchema: { type: 'object', properties: { a: { type: 'string', description: long } } } };

  it('is on by default and read back from stored settings', () => {
    expect(DEFAULT_SETTINGS.editmameiAiLightTools).toBe(true);
    expect(parseSettings(null).editmameiAiLightTools).toBe(true);
    expect(parseSettings(JSON.stringify({ editmameiAiLightTools: false })).editmameiAiLightTools).toBe(false);
    expect(parseSettings(JSON.stringify({ editmameiAiLightTools: 'no' })).editmameiAiLightTools).toBe(true);
  });
  it('picks the light view for local models and for Editmamei AI while the setting is on', () => {
    expect(toolView('local', false, true)).toBe('light');
    expect(toolView('saved', true, true)).toBe('light');
    expect(toolView('saved', true, false)).toBe('full');
    expect(toolView('saved', false, true)).toBe('full');
    expect(toolView('hosted', false, true)).toBe('full');
  });
  it('the light view is shorter than the full one', () => {
    const [light] = toolSpecsForView([tool], 'light');
    const [full] = toolSpecsForView([tool], 'full');
    expect(light.description.length).toBeLessThanOrEqual(LOCAL_DESCRIPTION_CHARS);
    expect(full.description.length).toBeLessThanOrEqual(HOSTED_DESCRIPTION_CHARS);
    expect(light.description.length).toBeLessThan(full.description.length);
    expect(JSON.stringify(light.inputSchema).length).toBeLessThan(JSON.stringify(full.inputSchema).length);
  });
});

describe('balance label', () => {
  it('shows dollars with cents', () => {
    expect(balanceLabel(2.6081)).toBe('Editmamei AI balance: $2.61');
    expect(balanceLabel(0.25)).toBe('Editmamei AI balance: $0.25');
    expect(balanceLabel(0.18)).toBe('Editmamei AI balance: $0.18, running low. Ask Editmamei for a top-up.');
    expect(balanceLabel(0)).toBe('Editmamei AI balance: $0.00. Ask Editmamei for a top-up.');
    expect(balanceLabel(-0.2)).toBe('Editmamei AI balance: $0.00. Ask Editmamei for a top-up.');
  });
});

describe('image history for Editmamei AI', () => {
  const img = (n: number) => ({ data: `AAA${n}`, mimeType: 'image/jpeg' });
  /** A preview step: the model asks, the tool answers with `count` images. */
  const step = (n: number, count = 1): ChatMsg[] => [
    { role: 'assistant', text: '', toolCalls: [{ id: `c${n}`, name: 'ps_get_preview', args: {} }] },
    {
      role: 'tool',
      callId: `c${n}`,
      name: 'ps_get_preview',
      args: {},
      text: `preview ${n}`,
      images: Array.from({ length: count }, (_, i) => img(n * 10 + i)),
      isError: false
    }
  ];
  const chat = (steps: number): ChatMsg[] => [
    { role: 'user', text: 'Make it better.' },
    ...Array.from({ length: steps }, (_, i) => step(i + 1)).flat()
  ];
  const imagesIn = (out: unknown[]) => JSON.stringify(out).match(/data:image\/jpeg;base64,AAA/g)?.length ?? 0;

  it('keeps the newest images in place, up to the budget, counting images not messages', () => {
    expect([...imageBudget(chat(5), 4)].sort((a, b) => a - b)).toEqual([4, 6, 8, 10]);
    const wide: ChatMsg[] = [{ role: 'user', text: 'x' }, ...step(1, 3), ...step(2, 2)];
    expect([...imageBudget(wide, 4)]).toEqual([4]); // 2 + 3 > 4: only the newest message's
    expect([...imageBudget(wide, 5)].sort()).toEqual([2, 4]);
    expect(EDITMAMEI_AI_MAX_IMAGES).toBe(4);
  });

  it('gets the images of the whole chat from 98 on, and the newest up to any smaller number', () => {
    const long = chat(95);
    expect(imageBudget(long, 97).size).toBe(95);
    // More than 90 previews: the oldest go, many at once.
    expect(imageBudget(long, 98).size).toBe(49);
    expect(imagesIn(toOpenAIMessages('S', long, true, 'p', 100))).toBe(49);
    expect(imagesIn(toOpenAIMessages('S', long, true, 'p', 97))).toBe(95);
  });

  it('stops at what one request can hold, whatever the number', () => {
    const large = chat(20).map((m) => (m.role === 'tool' ? { ...m, images: [{ data: 'A'.repeat(2_000_000), mimeType: 'image/jpeg' }] } : m)) as ChatMsg[];
    expect(imageBudget(large, 50).size).toBe(8);
    expect(imageBudget(large, 4).size).toBe(4);
  });

  it('sends at most the budget, and other providers still get only the newest message', () => {
    expect(imagesIn(toOpenAIMessages('s', chat(6), true, 'p', 4))).toBe(4);
    expect(imagesIn(toOpenAIMessages('s', chat(6), true, 'p'))).toBe(1);
    expect(imagesIn(toOpenAIMessages('s', chat(6), false, 'p', 4))).toBe(0);
  });

  it("doesn't rewrite the conversation's start from call to call while within the budget (the cache stays warm)", () => {
    for (let k = 1; k < 4; k++) {
      const before = JSON.stringify(toOpenAIMessages('s', chat(k), true, 'p', 4));
      const after = JSON.stringify(toOpenAIMessages('s', chat(k + 1), true, 'p', 4));
      expect(after.startsWith(before.slice(0, -1))).toBe(true);
    }
    // Without the budget, a new preview rewrites the earlier one (the old behavior other providers keep).
    const a = JSON.stringify(toOpenAIMessages('s', chat(1), true, 'p'));
    const b = JSON.stringify(toOpenAIMessages('s', chat(2), true, 'p'));
    expect(b.startsWith(a.slice(0, -1))).toBe(false);
  });
});

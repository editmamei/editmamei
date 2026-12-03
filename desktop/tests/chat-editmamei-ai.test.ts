import { describe, expect, it } from 'vitest';
import { PROVIDER_PRESETS, balanceLabel, isEditmameiAiBase } from '../src/lib/chat/openai';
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

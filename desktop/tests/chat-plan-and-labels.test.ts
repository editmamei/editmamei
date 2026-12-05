// F05: "Go ahead" only under a reply that proposes a plan. F16: tool cards name the call in plain words.
import { describe, expect, it } from 'vitest';
import { isPlanReply } from '../src/lib/chat/tools';
import { cardLabel, toolTitle } from '../src/lib/chat/describe';
import { systemPrompt } from '../src/lib/chat/prompt';

describe('isPlanReply', () => {
  it('is true for a numbered plan, or the Go ahead line the plan prompt asks for', () => {
    expect(isPlanReply('Here is the plan:\n1. Lift the shadows with Curves.\n2. Warm the white balance.\n\nClick "Go ahead" to carry it out.')).toBe(true);
    expect(isPlanReply('1) Crop to 4:5\n2) Brighten the face')).toBe(true);
    expect(isPlanReply('Brighten the face, then crop. Click Go ahead when ready.')).toBe(true);
  });

  it('is false for an answer to a question, a bulleted list, or a single step', () => {
    expect(isPlanReply('I can retouch photos, make layouts and export for print or the web.')).toBe(false);
    expect(isPlanReply('I can help with:\n- retouching\n- layouts\n- exports')).toBe(false);
    expect(isPlanReply('1. Only one thing to do here.')).toBe(false);
    expect(isPlanReply('It was taken in 2019. The year 2020 is next.')).toBe(false);
  });

  it('the plan prompt says a plain question gets no plan', () => {
    const p = systemPrompt({ canSeeImages: true, editor: 'Photoshop', mode: 'plan' });
    expect(p).toContain('numbered plan');
    expect(p).toContain('If the user only asks a question, just answer it');
    expect(systemPrompt({ canSeeImages: true, editor: 'Photoshop', mode: 'edit' })).not.toContain('Go ahead');
  });
});

describe('tool card labels', () => {
  it('use the plain line for a known call', () => {
    expect(cardLabel('ps_ping', {}, { editor: 'Photoshop' })).toBe('Check that Photoshop is connected');
    expect(cardLabel('gimp_ping', {}, { editor: 'GIMP' })).toBe('Check that GIMP is connected');
  });

  it('fall back to a readable tool name, never the raw id', () => {
    expect(toolTitle('ps_select_sky')).toBe('Select sky');
    expect(toolTitle('make_graphic')).toBe('Make graphic');
    expect(cardLabel('ps_select_sky', {})).toBe('Select sky');
    expect(cardLabel('ps_select_sky', {})).not.toContain('_');
  });
});

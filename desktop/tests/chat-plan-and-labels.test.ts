// F05: "Go ahead" only under a reply that proposes a plan. F16: tool cards name the call in plain words.
import { describe, expect, it } from 'vitest';
import { isPlanReply } from '../src/lib/chat/tools';
import { cardLabel, toolTitle } from '../src/lib/chat/describe';
import { modeInHistory, modeNote, noteModeChange, systemPrompt } from '../src/lib/chat/prompt';
import type { ChatMsg } from '../src/lib/chat/types';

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

  it('the prompt says a plain question in Plan mode gets no plan', () => {
    const p = systemPrompt({ canSeeImages: true, editor: 'Photoshop' });
    expect(p).toContain('numbered plan');
    expect(p).toContain('If the user only asks a question, just answer it');
  });
});

describe('mode changes', () => {
  it('note the mode on the message that starts a turn only when it changes, and keep what the person sees', () => {
    const msgs: ChatMsg[] = [{ role: 'user', text: 'hi' }];
    // A chat starts in Edit mode: nothing to say.
    expect(noteModeChange(msgs, 'edit')).toBe(false);
    expect(msgs[0]).toEqual({ role: 'user', text: 'hi' });
    msgs.push({ role: 'assistant', text: 'Hello.', toolCalls: [] }, { role: 'user', text: 'what would you do?' });
    expect(noteModeChange(msgs, 'plan')).toBe(true);
    expect(msgs[2]).toEqual({ role: 'user', text: `what would you do?\n\n${modeNote('plan')}`, shown: 'what would you do?' });
    expect(modeInHistory(msgs)).toBe('plan');
    msgs.push({ role: 'assistant', text: '1. a\n2. b', toolCalls: [] }, { role: 'user', text: 'and the sky?' });
    expect(noteModeChange(msgs, 'plan')).toBe(false);
    msgs.push({ role: 'assistant', text: 'ok', toolCalls: [] }, { role: 'user', text: 'Go ahead with that plan.' });
    expect(noteModeChange(msgs, 'edit')).toBe(true);
    expect((msgs[6] as { text: string }).text.endsWith(modeNote('edit'))).toBe(true);
    expect(modeInHistory(msgs)).toBe('edit');
  });

  it('keep the shown text of a message with attachments', () => {
    const msgs: ChatMsg[] = [{ role: 'user', text: 'look\n\n[file text]', shown: 'look' }];
    noteModeChange(msgs, 'plan');
    expect(msgs[0]).toMatchObject({ shown: 'look', text: `look\n\n[file text]\n\n${modeNote('plan')}` });
  });

  it('leave the system prompt the same in both modes', () => {
    const p = systemPrompt({ canSeeImages: true, editor: 'Photoshop' });
    expect(p).toContain(modeNote('plan').slice(1, 20));
    expect(p).toContain('Go ahead');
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

import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import ToolCard from '../src/lib/chat/ToolCard.svelte';
import { cardLabel } from '../src/lib/chat/describe';
import { atEnd, conversationItems, FOLLOW_SLACK, follows, stepsCountText, stepsOpen, stepsSummary } from '../src/lib/chat/steps';
import type { ChatMsg } from '../src/lib/chat/types';
import ConversationTest from './fixtures/ConversationTest.svelte';

type Tool = Extract<ChatMsg, { role: 'tool' }>;
const PNG = 'iVBORw0KGgo=';
const tool = (callId: string, over: Partial<Tool> = {}): Tool => ({
  role: 'tool',
  callId,
  name: 'preview',
  args: {},
  text: 'ok',
  images: [],
  isError: false,
  ...over
});
const calling = (): ChatMsg => ({ role: 'assistant', text: '', toolCalls: [] });

describe('the conversation layout', () => {
  it('folds a run of calls into one row, across the replies that hold only calls', () => {
    const messages: ChatMsg[] = [
      { role: 'user', text: 'a card' },
      calling(),
      tool('a'),
      calling(),
      tool('b'),
      tool('c'),
      { role: 'assistant', text: 'Laying it out now.', toolCalls: [] },
      tool('d'),
      { role: 'assistant', text: 'Done.', toolCalls: [] },
      { role: 'notice', text: 'Stopped.' }
    ];
    const items = conversationItems(messages);
    expect(items.map((x) => (x.kind === 'steps' ? `steps:${x.steps.map((s) => s.i).join(',')}` : `${x.m.role}:${x.i}`))).toEqual([
      'user:0',
      'steps:2,4,5',
      'assistant:6',
      // One call alone keeps its own card.
      'tool:7',
      'assistant:8',
      'notice:9'
    ]);
  });

  it('leaves out a call held back while its tools loaded, so the retry is the one step', () => {
    const held = tool('a', { name: 'make_graphic', isError: true, text: 'was not run: its family was not loaded', loaded: ['make_graphic'] });
    const messages: ChatMsg[] = [{ role: 'user', text: 'a card' }, calling(), held, calling(), tool('b', { name: 'make_graphic' }), tool('c')];
    const items = conversationItems(messages);
    expect(items).toHaveLength(2);
    const row = items[1];
    expect(row.kind === 'steps' && row.steps.map((s) => s.m.callId)).toEqual(['b', 'c']);
    expect(row.kind === 'steps' && stepsSummary(row.steps).failed).toBe(0);
    // Held because its family was loaded earlier in the same reply: nothing new loaded, still left out.
    const sameReply = tool('h', { isError: true, text: 'was loaded in this same reply', loaded: [] });
    expect(conversationItems([sameReply, tool('i'), tool('j')]).flatMap((x) => (x.kind === 'steps' ? x.steps.map((s) => s.m.callId) : []))).toEqual(['i', 'j']);
    // A load the model asked for, and a call that failed for another reason, still show.
    const shown = conversationItems([tool('l', { name: 'load_tools', loaded: ['fill'] }), tool('f', { isError: true, text: 'No document.' })]);
    expect(shown.flatMap((x) => (x.kind === 'steps' ? x.steps.map((s) => s.m.callId) : []))).toEqual(['l', 'f']);
  });

  it('sums a row: count, what failed (not what the person declined), running, asking, newest call and picture', () => {
    const steps = [
      tool('a', { images: [{ data: 'old', mimeType: 'image/png' }] }),
      tool('b', { isError: true, text: 'new_canvas needs width, height.' }),
      tool('c', { isError: true, approval: { state: 'denied', destructive: false, everyTime: true } }),
      tool('d', { images: [{ data: PNG, mimeType: 'image/png' }] }),
      tool('e', { name: 'export_photo', pending: true, approval: { state: 'asking', destructive: false, everyTime: true } })
    ].map((m, i) => ({ m, i }));
    const s = stepsSummary(steps);
    expect(s).toMatchObject({ count: 5, failed: 1, running: true, asking: true, image: { data: PNG } });
    expect(s.newest.callId).toBe('e');
    expect(stepsCountText(s)).toBe("5 steps · 1 didn't work");
    expect(stepsCountText({ count: 1, failed: 0 })).toBe('1 step');
  });

  it('pictures a comparison by the photo as it is now, not as it was', () => {
    const images = ['before', 'after'].map((data) => ({ data, mimeType: 'image/jpeg' }));
    const [row] = conversationItems([tool('a'), tool('b', { name: 'compare', images })]);
    expect(row.kind === 'steps' && stepsSummary(row.steps).image?.data).toBe('after');
  });
});

describe('the folded row on screen', () => {
  const run = (extra: Partial<Tool> = {}): ChatMsg[] => [
    { role: 'user', text: 'a card' },
    tool('a', { name: 'tool_guide', args: { tool: 'make_graphic' }, text: '# make_graphic: Make a graphic' }),
    tool('b', { name: 'make_graphic', args: { op: 'preview' }, images: [{ data: PNG, mimeType: 'image/png' }] }),
    tool('c', { name: 'export_photo', args: {}, text: 'Exported.', ...extra })
  ];

  it('shows the count and the newest step, keeps every card inside, and what goes under a card in view', () => {
    const { body } = render(ConversationTest, { props: { messages: run() } });
    expect(body).toContain('data-testid="steps-row"');
    expect(body).toContain('3 steps');
    expect(body.match(/data-testid="tool-card"/g)).toHaveLength(3);
    // Outside the fold: one for each call, after the row's cards.
    expect(body.match(/data-testid="under-tool"/g)).toHaveLength(3);
    expect(body.lastIndexOf('data-testid="tool-card"')).toBeLessThan(body.indexOf('data-testid="under-tool"'));
    expect(body).not.toMatch(/<details[^>]*\sopen/);
  });

  it('says it is working while a call runs, and opens itself when a call asks first', () => {
    const working = render(ConversationTest, { props: { messages: run({ pending: true }) } }).body;
    expect(working).toContain('Working');
    const asking = render(ConversationTest, {
      props: { messages: run({ pending: true, approval: { state: 'asking', destructive: false, everyTime: true } }) }
    }).body;
    expect(asking).toMatch(/<details[^>]*\sopen/);
  });

  it('keeps the row the way the person left it while new calls arrive', () => {
    // Untouched: open only while a call asks.
    expect(stepsOpen(undefined, false)).toBe(false);
    expect(stepsOpen(undefined, true)).toBe(true);
    // Opened by hand: stays open when the next call does not ask.
    expect(stepsOpen(true, false)).toBe(true);
    // Closed by hand: stays closed while nothing asks...
    expect(stepsOpen(false, false)).toBe(false);
    // ...and opens when a call asks, so the question is never hidden.
    expect(stepsOpen(false, true)).toBe(true);
  });

  it('follows new messages only from the end of the conversation', () => {
    const view = (fromEnd: number) => ({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - fromEnd });
    expect(atEnd(view(0))).toBe(true);
    expect(atEnd(view(FOLLOW_SLACK))).toBe(true);
    expect(atEnd(view(FOLLOW_SLACK + 1))).toBe(false);
    expect(atEnd(view(800))).toBe(false);
    // Shorter than the view: nothing to scroll, always at the end.
    expect(atEnd({ scrollHeight: 300, clientHeight: 500, scrollTop: 0 })).toBe(true);
  });

  it('stops following on any move up, and follows again from the end', () => {
    const at = (scrollTop: number, scrollHeight = 2000) => ({ scrollHeight, clientHeight: 500, scrollTop });
    // Down to the end, or held there: follows.
    expect(follows(1400, at(1500))).toBe(true);
    expect(follows(1500, at(1500))).toBe(true);
    // A small move up, still within the slack: the person is reading, so it stops.
    expect(follows(1500, at(1490))).toBe(false);
    // Down but short of the end: still not following.
    expect(follows(800, at(1000))).toBe(false);
    // Down into the slack: following again, without reaching the very end.
    expect(follows(1400, at(1470))).toBe(true);
    // A move up that leaves the view within a pixel of the very end is the content getting shorter.
    expect(follows(1500, at(1299.5, 1800))).toBe(true);
    // The content got shorter and the view sits at its very end: still following.
    expect(follows(1500, at(1300, 1800))).toBe(true);
  });

  it('keeps following when a picture grew the content before the move to the end was heard', () => {
    const at = (scrollTop: number, scrollHeight: number) => ({ scrollHeight, clientHeight: 500, scrollTop });
    expect(follows(1400, at(1500, 2400), true)).toBe(true);
    expect(follows(1500, at(1500, 2400), true)).toBe(true);
    // Any move up is still the person's, and one who was reading further up is not taken to the end.
    expect(follows(1500, at(1499, 2400), true)).toBe(false);
    expect(follows(1400, at(1500, 2400), false)).toBe(false);
  });

  it('shows a notice as a card with the screen\u2019s next step, told which notice is the newest', () => {
    const { body } = render(ConversationTest, {
      props: {
        messages: [
          { role: 'notice', text: 'Stopped.' },
          { role: 'user', text: 'go on' },
          { role: 'notice', text: 'This chat has reached its limit.' }
        ]
      }
    });
    expect(body.match(/data-testid="after-notice" data-last="(true|false)"/g)).toEqual([
      'data-testid="after-notice" data-last="false"',
      'data-testid="after-notice" data-last="true"'
    ]);
  });
});

describe('tool cards in plain words', () => {
  it('name guide reads, the design tool and a blank canvas plainly', () => {
    expect(cardLabel('tool_guide', { tool: 'make_graphic' })).toBe('Read how to use make graphic');
    expect(cardLabel('tool_guide', { query: 'birthday card' })).toBe('Look up a tool for "birthday card"');
    expect(cardLabel('make_graphic', { op: 'preview' })).toBe('Lay out the design and look at it');
    expect(cardLabel('make_graphic', { op: 'build' })).toBe('Build the design as layers');
    expect(cardLabel('blank_canvas', { width: 1080, height: 1350, background: 'white' })).toBe('Start a blank canvas, 1080 by 1350 pixels');
    expect(cardLabel('new_canvas', {})).toBe('Start a blank canvas');
  });

  it('name each step of making a font, and give no harmless line to one they do not know', () => {
    const font = (args: Record<string, unknown>) => cardLabel('make_font', args, { doc: 'sign.jpg', editor: 'GIMP' });
    expect(font({ op: 'draw', words: 'Paper Moon' })).toBe('Draw three versions of a font');
    expect(font({ op: 'draw', document: 'ps:3', whose: 'mine' })).toBe('Draw a font from the lettering in sign.jpg');
    expect(font({ op: 'change', font: 'f1:B' })).toBe('Change the font f1:B and compare it with how it was');
    expect(font({ op: 'save', font: 'f1:B', name: 'Paper Moon' })).toBe('Save the font Paper Moon and make it ready to use on this computer');
    expect(font({ op: 'save', font: 'Paper Moon' })).toBe('Save the font Paper Moon and make it ready to use on this computer');
    expect(font({ op: 'delete', font: 'Paper Moon' })).toBe('Delete your font Paper Moon from this computer');
    expect(font({ op: 'list' })).toBe('List your fonts');
    expect(font({ op: 'send' })).toBe('Make font');
    // A chat in a browser names no editor, and may be about no computer.
    expect(cardLabel('make_font', { op: 'save', font: 'f1:B', name: 'Paper Moon' })).toBe('Save the font Paper Moon and make it ready to use');
    expect(cardLabel('make_font', { op: 'delete', font: 'Paper Moon' })).toBe('Delete your font Paper Moon');
  });

  it('name the small font tools as the tool they stand for', () => {
    const at = { doc: 'sign.jpg', editor: 'GIMP' as const };
    expect(cardLabel('draw_font', { first: 'tall' }, at)).toBe('Draw three versions of a font');
    expect(cardLabel('font_from_photo', { whose: 'mine' }, at)).toBe('Draw a font from the lettering in sign.jpg');
    expect(cardLabel('change_font', { font: 'f1:B' }, at)).toBe('Change the font f1:B and compare it with how it was');
    expect(cardLabel('save_font', { font: 'f1:B', name: 'Paper Moon' }, at)).toBe('Save the font Paper Moon and make it ready to use on this computer');
    expect(cardLabel('my_fonts', {}, at)).toBe('List your fonts');
  });

  it('leave out the text of a look-up that worked, and show a failed step whole', () => {
    const guide = render(ToolCard, { props: { call: tool('g', { name: 'tool_guide', args: { tool: 'fill' }, text: '# fill: Fill Paint a color' }) } }).body;
    const row = guide.slice(0, guide.indexOf('</summary>'));
    expect(row).not.toContain('Paint a color');
    const failed = render(ToolCard, { props: { call: tool('f', { name: 'new_canvas', isError: true, text: 'new_canvas needs width, height.' }) } }).body;
    expect(failed).toContain('data-testid="tool-card-error"');
    expect(failed).toContain('new_canvas needs width, height.');
  });
});

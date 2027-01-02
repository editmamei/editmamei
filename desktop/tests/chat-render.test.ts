import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Markdown from '../src/lib/chat/Markdown.svelte';
import ToolCard from '../src/lib/chat/ToolCard.svelte';
import { parseMarkdown } from '../src/lib/chat/markdown';
import type { ChatMsg } from '../src/lib/chat/types';
import ConversationTest from './fixtures/ConversationTest.svelte';

const ATTACKS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '**bold** <b onmouseover=alert(1)>hover</b>',
  '[click](javascript:alert(1)) ![x](https://evil.example/a.png)',
  '```\n<script>alert(2)</script>\n```',
  '- <svg onload=alert(1)>\n- `<iframe src=x>`'
];

describe('model text renders inert', () => {
  for (const attack of ATTACKS) {
    it(`escapes: ${attack.slice(0, 40).replace(/\n/g, ' ')}`, () => {
      const { body } = render(Markdown, { props: { text: attack } });
      expect(body).not.toMatch(/<script/i);
      expect(body).not.toMatch(/<img/i);
      expect(body).not.toMatch(/<svg/i);
      expect(body).not.toMatch(/<iframe/i);
      expect(body).not.toMatch(/<a[\s>]/i);
      // event handler attributes only count when they sit inside a real tag
      expect(body).not.toMatch(/<[a-z][^>]*\son\w+=/i);
    });
  }

  it('shows the attack as literal text', () => {
    const { body } = render(Markdown, { props: { text: '<img src=x onerror=alert(1)>' } });
    expect(body).toContain('&lt;img src=x onerror=alert(1)>');
  });

  it('keeps a tool result inert in the tool card too', () => {
    const { body } = render(ToolCard, {
      props: {
        call: {
          role: 'tool',
          callId: '1',
          name: 'ps_inspect',
          args: { note: '<script>alert(1)</script>' },
          text: '<img src=x onerror=alert(1)>',
          images: [],
          isError: false
        }
      }
    });
    expect(body).not.toMatch(/<script/i);
    expect(body).not.toMatch(/<img/i);
    expect(body).toContain('&lt;img');
  });

  it('says that a call changes a settings file or spends credits, and then offers no "allow all"', () => {
    const card = (approval: object) =>
      render(ToolCard, {
        props: {
          call: {
            role: 'tool',
            callId: '1',
            name: 'develop',
            args: {},
            text: '',
            images: [],
            isError: false,
            approval: { state: 'asking', destructive: false, ...approval }
          },
          answers: { decide: () => {}, allowAll: () => {}, folderToGrant: () => null }
        }
      }).body;
    expect(card({ sidecar: true })).toContain('approval-sidecar');
    expect(card({ credits: true })).toContain('approval-credits');
    for (const need of [{ sidecar: true }, { credits: true }]) expect(card(need)).not.toContain('approval-allow-all');
    expect(card({})).toContain('approval-allow-all');
    expect(card({})).not.toMatch(/approval-(sidecar|credits)/);
  });

  it('asks about a call only where something can answer', () => {
    const call = {
      role: 'tool' as const,
      callId: '1',
      name: 'layer',
      args: { op: 'delete' },
      text: '',
      images: [],
      isError: false,
      pending: true,
      approval: { state: 'asking' as const, destructive: true }
    };
    const alone = render(ToolCard, { props: { call } }).body;
    expect(alone).not.toContain('data-testid="approval-card"');
    expect(alone).toContain('waiting for your answer');
    const answers = { decide: () => {}, allowAll: () => {}, folderToGrant: () => null };
    expect(render(ToolCard, { props: { call, answers } }).body).toContain('data-testid="approval-card"');
  });

  it('shows the call that a yes runs, with the file it writes, when a small tool asks', () => {
    const asked: unknown[] = [];
    const answers = { decide: () => {}, allowAll: () => {}, folderToGrant: (...a: unknown[]) => (asked.push(a), null) };
    const args = { mode: 'save', output_path: 'D:/Example/pear.psd' };
    const { body } = render(ToolCard, {
      props: {
        call: {
          role: 'tool',
          callId: '1',
          name: 'keep_photo',
          args: { as: 'pear' },
          text: '',
          images: [],
          isError: false,
          pending: true,
          approval: { state: 'asking', destructive: false },
          runs: { name: 'export_photo', args }
        },
        answers
      }
    });
    const card = body.slice(0, body.indexOf('data-testid="tool-card"'));
    expect(card).toContain('<div class="mt-1 font-mono">export_photo</div>');
    expect(card).toContain('output_path: D:/Example/pear.psd');
    expect(card).toContain('"mode":"save"');
    expect(asked).toEqual([['export_photo', args]]);
    // The step itself keeps the call as the assistant made it.
    expect(body.slice(card.length)).toContain('{"as":"pear"}');
  });
});

describe('the chat screen', () => {
  it('takes the height that is left under a notice, and keeps up with a picture that loads', () => {
    const read = (f: string) => readFileSync(resolve(__dirname, '../src', f), 'utf8');
    const root = /<div\s+bind:this=\{root\}\s+class="([^"]*)"[^>]*?data-testid="chat"\s*>/.exec(read('screens/Chat.svelte'))?.[1].split(' ') ?? [];
    expect(root).toEqual(expect.arrayContaining(['flex-1', 'first:-mt-8']));
    expect(root).not.toContain('-m-8');
    expect(root.filter((c) => /^h-/.test(c))).toEqual([]);
    expect(read('screens/Chat.svelte')).toContain('onloadcapture={onPicture}');
    expect(read('screens/Chat.svelte')).toContain('follows(lastTop, list, following)');
    expect(read('App.svelte')).toMatch(/<main [^>]*nav\.current === 'chat' [^?]*\? 'flex flex-col'/);
  });

  it('gives every tool card the answers, or a call that asks first would wait with no buttons', () => {
    const screen = readFileSync(resolve(__dirname, '../src/screens/Chat.svelte'), 'utf8');
    const tags = [...screen.matchAll(/<(Conversation|ToolCard)\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(2);
    for (const t of tags) expect(t, t).toMatch(/\{answers\}|answers=\{/);
  });
});

describe('Conversation', () => {
  it('shows each kind of message, inert, with the tool card and what goes under it', () => {
    const messages: ChatMsg[] = [
      { role: 'user', text: 'Brighten <b>it</b>' },
      { role: 'assistant', text: 'Looking **now**.', toolCalls: [] },
      { role: 'tool', callId: 'c', name: 'preview', args: {}, text: '<img src=x>', images: [], isError: false },
      { role: 'notice', text: 'Stopped.' }
    ];
    const { body } = render(ConversationTest, { props: { messages } });
    for (const id of ['msg-user', 'msg-assistant', 'tool-card', 'msg-notice', 'under-tool']) expect(body).toContain(`data-testid="${id}"`);
    expect(body).toContain('<strong>now</strong>');
    expect(body).not.toMatch(/<b>|<img/i);
  });

  it('shows the picture of a font in full, outside the folded steps, and not one the model took for itself', () => {
    const images = [{ mimeType: 'image/png', data: 'QUJD' }];
    const step = (callId: string, name: string, more: object = {}): ChatMsg => ({
      role: 'tool', callId, name, args: { op: 'draw' }, text: 'ok', images, isError: false, ...more
    });
    const pictures = (messages: ChatMsg[]) => {
      const { body } = render(ConversationTest, { props: { messages } });
      return { body, count: body.split('data-testid="step-picture"').length - 1 };
    };
    for (const name of ['make_font', 'draw_font', 'font_from_photo', 'change_font']) expect(pictures([step('a', name)]).count, name).toBe(1);
    const folded = pictures([step('a', 'preview'), step('b', 'make_font'), step('c', 'make_font')]);
    expect(folded.count).toBe(2);
    expect(folded.body.indexOf('data-testid="step-picture"')).toBeGreaterThan(folded.body.lastIndexOf('</details>'));
    expect(pictures([step('a', 'preview'), step('b', 'make_graphic'), step('c', 'save_font')]).count).toBe(0);
    expect(pictures([step('a', 'make_font', { isError: true }), step('b', 'make_font', { pending: true })]).count).toBe(0);
  });

  it('shows a comparison in full, before and after side by side, outside the folded steps', () => {
    const images = [{ mimeType: 'image/jpeg', data: 'QkVGT1JF' }, { mimeType: 'image/jpeg', data: 'QUZURVI=' }];
    const compare = (more: object = {}): ChatMsg => ({
      role: 'tool', callId: 'c', name: 'compare', args: { op: 'before_after' }, text: 'ok', images, isError: false, ...more
    });
    const preview: ChatMsg = { role: 'tool', callId: 'p', name: 'preview', args: {}, text: 'ok', images: [images[0]], isError: false };
    const shown = (messages: ChatMsg[]) => {
      const { body } = render(ConversationTest, { props: { messages } });
      return body.slice(body.lastIndexOf('</details>'));
    };
    const pair = shown([preview, compare()]);
    expect(pair.split('data-testid="step-picture"').length - 1).toBe(2);
    expect(pair).toMatch(/QkVGT1JF"[^>]*alt="Before: [\s\S]*QUZURVI="[^>]*alt="After: /);
    const one = shown([preview, compare({ images: [images[0]] })]);
    expect(one.split('data-testid="step-picture"').length - 1).toBe(1);
    expect(one).not.toMatch(/Before|After/);
    for (const none of [{ images: [] }, { isError: true }, { pending: true }]) {
      expect(shown([preview, compare(none)]), JSON.stringify(none)).not.toContain('step-picture');
    }
  });
});

describe('markdown tree', () => {
  it('reads paragraphs, lists, code and emphasis', () => {
    const blocks = parseMarkdown('Hello **there** and `code`.\n\n- one\n- two\n\n1. first\n\n```\nx < y\n```');
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'list', 'list', 'code']);
    const p = blocks[0] as Extract<(typeof blocks)[number], { kind: 'paragraph' }>;
    expect(p.inline.map((i) => i.kind)).toEqual(['text', 'bold', 'text', 'code', 'text']);
    expect((blocks[3] as { text: string }).text).toBe('x < y');
  });
});

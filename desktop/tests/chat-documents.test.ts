import { describe, expect, it } from 'vitest';
import { composeMessage, type Attachment } from '../src/lib/chat/attachments';
import { toAnthropicMessages } from '../src/lib/chat/anthropic';
import { MAX_SENT_BASE64, newestDocIndex, pdfSentNote, sendable, textWithoutPdfText } from '../src/lib/chat/documents';
import { serializeChat } from '../src/lib/chat/history';
import { openaiProvider, refusedRequest, toOpenAIMessages, type OpenAIIO } from '../src/lib/chat/openai';
import type { ChatMsg } from '../src/lib/chat/types';

const pdf: Attachment = { id: '1', name: 'brief.pdf', kind: 'document', text: 'Warm tones, crop 4:5', pdf: 'JVBERi0=', pages: 2 };
const docx: Attachment = { id: '2', name: 'notes.docx', kind: 'document', text: 'Soft light' };

function userWith(attachments: Attachment[], typed = 'edit it'): ChatMsg {
  const m = composeMessage(typed, attachments, true, 'tag1');
  return { role: 'user', text: m.text, documents: m.documents };
}

describe('documents in a message', () => {
  it('frames each document like a file, and keeps PDFs that may be sent as themselves', () => {
    const m = composeMessage('edit it', [pdf, docx], true, 'tag1');
    expect(m.text).toContain('--- Attached file tag1: brief.pdf (2 pages) ---\nWarm tones, crop 4:5\n--- End of file tag1 ---');
    expect(m.text).toContain('--- Attached file tag1: notes.docx ---\nSoft light\n--- End of file tag1 ---');
    expect(m.documents).toHaveLength(1);
    expect(m.documents[0]).toMatchObject({ name: 'brief.pdf', data: 'JVBERi0=' });
    expect(m.text).toContain(m.documents[0].framed);
    expect(m.chips.map((c) => c.kind)).toEqual(['document', 'document']);
  });

  it('says so when no text could be read', () => {
    const m = composeMessage('', [{ ...docx, text: '  ' }], true, 'tag1');
    expect(m.text).toContain('[No text could be read from this document.');
  });

  it('swaps a sent PDF for its note and finds the newest message with PDFs', () => {
    const a = userWith([pdf]);
    const b: ChatMsg = { role: 'user', text: 'and again' };
    const docs = (a as Extract<ChatMsg, { role: 'user' }>).documents!;
    const swapped = textWithoutPdfText(a.text, docs);
    expect(swapped).toContain(pdfSentNote('brief.pdf'));
    expect(swapped).not.toContain('Warm tones');
    expect(newestDocIndex([a, b])).toBe(0);
    expect(newestDocIndex([b])).toBe(-1);
  });
});

describe('PDFs to Claude', () => {
  it('sends the newest PDFs as document blocks before the text, and older ones as text', () => {
    const older = userWith([pdf], 'first');
    const newer = userWith([{ ...pdf, name: 'v2.pdf', text: 'Second brief' }], 'second');
    const out = toAnthropicMessages([older, { role: 'assistant', text: 'ok', toolCalls: [] }, newer]);
    const first = JSON.stringify(out[0]);
    expect(first).toContain('Warm tones');
    expect(first).not.toContain('"document"');
    const last = out[out.length - 1].content as any[];
    expect(last[0]).toMatchObject({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' }, title: 'v2.pdf' });
    const text = last.find((b) => b.type === 'text').text as string;
    expect(text).toContain(pdfSentNote('v2.pdf'));
    expect(text).not.toContain('Second brief');
  });
});

describe('how many PDFs go as documents', () => {
  it('keeps one request within 100 pages and the size limit, and sends the rest as their text', () => {
    const big = (name: string, pages?: number, bytes = 8): Attachment => ({ id: name, name, kind: 'document', text: `text of ${name}`, pdf: 'A'.repeat(bytes), ...(pages ? { pages } : {}) });
    const m = userWith([big('a.pdf', 60), big('b.pdf', 60), big('c.pdf', 30)]) as Extract<ChatMsg, { role: 'user' }>;
    expect(sendable(m.documents!).map((d) => d.name)).toEqual(['a.pdf', 'c.pdf']);
    const out = toAnthropicMessages([m]);
    const blocks = out[0].content as any[];
    expect(blocks.filter((b) => b.type === 'document').map((b) => b.title)).toEqual(['a.pdf', 'c.pdf']);
    const text = blocks.find((b) => b.type === 'text').text as string;
    expect(text).toContain('text of b.pdf');
    expect(text).not.toContain('text of a.pdf');
    // Size: two PDFs that each fit, but not together.
    const half = Math.floor(MAX_SENT_BASE64 / 2) + 1;
    expect(sendable([{ name: 'x', data: 'A'.repeat(half), framed: 'x', pages: 1 }, { name: 'y', data: 'A'.repeat(half), framed: 'y', pages: 1 }])).toHaveLength(1);
    // A PDF of unknown length takes the whole page allowance.
    expect(sendable([{ name: 'u', data: 'A', framed: 'u' }, { name: 'v', data: 'A', framed: 'v', pages: 1 }]).map((d) => d.name)).toEqual(['u']);
  });
});

describe('PDFs to OpenAI-style models', () => {
  it('sends file parts only when asked, and the text otherwise', () => {
    const msgs = [userWith([pdf])];
    const asFile = toOpenAIMessages('s', msgs, true, 'p', undefined, true)[1].content as any[];
    expect(asFile[1]).toEqual({ type: 'file', file: { filename: 'brief.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } });
    expect(asFile[0].text).toContain(pdfSentNote('brief.pdf'));
    const asText = toOpenAIMessages('s', msgs, true, 'p')[1].content;
    expect(typeof asText).toBe('string');
    expect(asText).toContain('Warm tones');
  });

  it('falls back to the text when the provider refuses the file, and remembers it once that works', async () => {
    expect(refusedRequest('Gateway answered with status 415. Unsupported.')).toBe(true);
    expect(refusedRequest('Gateway answered with status 500.')).toBe(false);
    const sent: any[] = [];
    const io: OpenAIIO = {
      chat: async (_id, _pid, body: any) => {
        sent.push(body);
        if (JSON.stringify(body).includes('"file"')) throw new Error('Gateway answered with status 400. Invalid content type: file.');
        return { choices: [{ message: { content: 'read it' } }] };
      }
    };
    const req = () => ({ system: 's', messages: [userWith([pdf])], tools: [], signal: new AbortController().signal, onText: () => {} }) as any;
    const opts = { providerId: 'gw-files', model: 'm', sendsImages: true, sendsFiles: true };
    expect((await openaiProvider(io, opts).complete(req())).text).toBe('read it');
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toContain('Warm tones');
    // The next turn goes straight to the text.
    await openaiProvider(io, opts).complete(req());
    expect(sent).toHaveLength(3);
    expect(JSON.stringify(sent[2])).not.toContain('"file"');
  });

  it('does not turn files off when the refusal had another cause', async () => {
    let calls = 0;
    const io: OpenAIIO = {
      chat: async () => {
        calls++;
        throw new Error('Gateway answered with status 400. Context too long.');
      }
    };
    const req = () => ({ system: 's', messages: [userWith([pdf])], tools: [], signal: new AbortController().signal, onText: () => {} }) as any;
    const opts = { providerId: 'gw-other', model: 'm', sendsImages: true, sendsFiles: true };
    await expect(openaiProvider(io, opts).complete(req())).rejects.toThrow('Context too long.');
    expect(calls).toBe(2);
    const seen: any[] = [];
    const ok: OpenAIIO = { chat: async (_i, _p, body) => (seen.push(body), { choices: [{ message: { content: 'ok' } }] }) };
    await openaiProvider(ok, opts).complete(req());
    expect(JSON.stringify(seen[0])).toContain('"file"');
  });
});

describe('saved chats', () => {
  it('drop the PDFs themselves and keep the text', () => {
    const out = serializeChat([userWith([pdf])]);
    expect('documents' in out[0]).toBe(false);
    expect(out[0].role === 'user' && out[0].text).toContain('Warm tones');
  });
});

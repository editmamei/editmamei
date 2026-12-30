import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Attachment } from '../src/lib/chat/attachments';
import { Draft } from '../src/lib/chat/draft.svelte';
import { approvalNeed, pathArgLines, readPaths } from '../src/lib/chat/tools';

const file: Attachment = { id: 'a', name: 'notes.md', kind: 'text', text: 'warm' };

describe('the message that is not sent yet', () => {
  it('is emptied only when it is taken', () => {
    const d = new Draft();
    d.text = 'Make it warmer';
    d.files.push(file);
    expect(d.take()).toEqual({ text: 'Make it warmer', files: [file] });
    expect([d.text, d.files.length]).toEqual(['', 0]);
  });

  it('keeps what was written when another screen adds words', () => {
    const d = new Draft();
    d.add('Design a poster');
    expect(d.text).toBe('Design a poster');
    d.add('');
    d.add('Design a poster');
    expect(d.text).toBe('Design a poster');
    d.add('Remove the sign');
    expect(d.text).toBe('Remove the sign');
    d.text = 'Keep the sky';
    d.add('Remove the sign');
    d.add('Design a poster');
    expect(d.text).toBe('Keep the sky\n\nDesign a poster');
    d.text += ' in blue';
    d.add('Remove the sign');
    expect(d.text).toBe('Keep the sky\n\nDesign a poster in blue\n\nRemove the sign');
    d.take();
    d.text = 'Remove the sign';
    d.add('Design a poster');
    expect(d.text).toBe('Remove the sign\n\nDesign a poster');
  });

  it('is not held by the chat screen, which goes away when another one is shown', () => {
    const screen = readFileSync(resolve(__dirname, '../src/screens/Chat.svelte'), 'utf8');
    expect(screen).toContain("import { draft } from '../lib/chat/draft.svelte'");
    expect(screen).not.toMatch(/let (draft|attached|attaching)\b/);
  });
});

describe('names that are not files', () => {
  it("a path's name and a layer's name ask for no folder", () => {
    expect(readPaths('path', { op: 'fill', path: 'Subject outline' })).toEqual([]);
    expect(readPaths('apply_image', { op: 'apply', source: 'Background' })).toEqual([]);
  });

  it('are not shown as files, and do not make every call ask', () => {
    for (const [name, field, value] of [['path', 'path', 'Subject outline'], ['apply_image', 'source', 'Background']] as const) {
      const tool = { name, annotations: {}, inputSchema: { type: 'object' as const, properties: { [field]: {} } } };
      expect(pathArgLines({ [field]: value }, name)).toEqual([]);
      expect(approvalNeed(tool, { [field]: value })).toEqual({ destructive: false, everyTime: false });
      expect(approvalNeed({ ...tool, name: 'some_new_verb' }, { [field]: value })?.everyTime).toBe(true);
    }
  });

  it('a file still counts: one that is saved, and one for the editor\'s own tool', () => {
    expect(pathArgLines({ file_path: 'C:/a/b.jpg' }, 'export_photo')).toEqual(['file_path: C:/a/b.jpg']);
    expect(pathArgLines({ op: 'fill', editor_options: { path: 'C:/a/b.txt' } }, 'path')).toEqual(['path: C:/a/b.txt']);
    expect(approvalNeed({ name: 'path', annotations: {} }, { op: 'fill', editor_options: { path: 'C:/a/b.txt' } })?.everyTime).toBe(true);
  });
});

// The app against the engine's published seam fixtures (fixtures/seam/): the verbs it calls by name, the Editing parts
// the chat loads, and the error result it reads. engine-drift.test.ts compares the app with the engine source; this
// compares it with what the engine promises, so a fixture change that drops a verb or changes the error result fails here.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CORE_VERBS, EDITING_PARTS } from '../src/lib/chat/families';
import { outcomeFromResult } from '../src/lib/chat/results';
import { mindsetTool, openTool, pingTool } from '../src/lib/tool-names';

interface Seam {
  verbs: { tools: { name: string; kind: string; family?: string }[] };
  errors: {
    envelope: { isError: boolean; content_first_text: string; verb_refusal_structured: string[] };
  };
}

const SEAM = resolve(__dirname, '../../fixtures/seam');
const current = (): Seam => ({
  verbs: JSON.parse(readFileSync(resolve(SEAM, 'verbs.json'), 'utf8')),
  errors: JSON.parse(readFileSync(resolve(SEAM, 'errors.json'), 'utf8')),
});

/** The verbs the app's own screens call when the engine has them (tool-names.ts). */
const all = () => true;
const SCREEN_VERBS = [
  openTool(all, 'Photoshop'),
  pingTool(all, 'Photoshop'),
  mindsetTool(all) as string,
];

/** A refusal shaped as the fixture describes it, as the app would receive it. */
function refusal(
  seam: Seam,
  message: string
): { isError: boolean; content: unknown[]; structuredContent: unknown } {
  const env = seam.errors.envelope;
  const first = env.content_first_text === 'message' ? message : '';
  const structured = Object.fromEntries(
    env.verb_refusal_structured.map((k) => [k, k === 'message' ? message : 'bad_input'])
  );
  return {
    isError: env.isError,
    content: [{ type: 'text', text: first }],
    structuredContent: structured,
  };
}

/** What the app relies on that the fixtures no longer give it. Empty when the seam holds. */
function seamProblems(seam: Seam): string[] {
  const problems: string[] = [];
  const names = new Map(seam.verbs.tools.map((t) => [t.name, t]));
  for (const name of [...SCREEN_VERBS, ...CORE_VERBS]) {
    if (!names.has(name)) problems.push(`the app calls ${name}, which the engine does not list`);
  }
  const parted = new Set(EDITING_PARTS.flatMap((p) => p.verbs));
  for (const t of seam.verbs.tools) {
    if (t.kind === 'verb' && t.family === 'editing' && !parted.has(t.name))
      problems.push(`Editing verb ${t.name} has no part`);
  }
  const out = outcomeFromResult(refusal(seam, 'No layer named Sky.'));
  if (!out.isError || out.text !== 'No layer named Sky.')
    problems.push('the app no longer reads a refusal as an error with its message');
  return problems;
}

describe('the app against the seam fixtures', () => {
  it('reads what it checks', () => {
    expect(SCREEN_VERBS).toEqual(['open_photo', 'status', 'my_mindset']);
  });

  it('holds on the current fixtures', () => {
    expect(seamProblems(current())).toEqual([]);
  });

  it('fails when a verb the app calls is removed', () => {
    const seam = current();
    seam.verbs.tools = seam.verbs.tools.filter((t) => t.name !== 'open_photo');
    expect(seamProblems(seam)).toContain(
      'the app calls open_photo, which the engine does not list'
    );
  });

  it('fails when an Editing verb is added without a part', () => {
    const seam = current();
    seam.verbs.tools.push({ name: 'new_edit', kind: 'verb', family: 'editing' });
    expect(seamProblems(seam)).toContain('Editing verb new_edit has no part');
  });

  it('fails when the error result stops carrying the message first', () => {
    const seam = current();
    seam.errors.envelope.content_first_text = 'code';
    expect(seamProblems(seam)).toContain(
      'the app no longer reads a refusal as an error with its message'
    );
  });
});

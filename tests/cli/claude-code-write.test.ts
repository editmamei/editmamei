import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs after the entry's temporary file is written and before the replace, standing in for a running Claude Code. */
let beforeReplace: ((target: string) => void) | null = null;

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...args);
      const path = String(args[0]);
      if (beforeReplace && path.endsWith('.tmp')) {
        beforeReplace(path.replace(/\.editmamei\.\d+\.tmp$/, ''));
      }
    },
  };
});

const { writeClaudeCodeEntry } = await import('@editmamei/cli/clients/claude-code.ts');

const entry = { command: 'node', args: ['/l.js'], env: { EDITMAMEI_LICENSE_KEY: 'k' } };
const written = { type: 'stdio', ...entry };

function configFile(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'cc-write-')), '.claude.json');
  writeFileSync(path, text);
  return path;
}

afterEach(() => {
  beforeReplace = null;
});

describe('writeClaudeCodeEntry', () => {
  it('changes only the editmamei entry and keeps the rest of the text as it was', async () => {
    const before = {
      numStartups: 3,
      projects: { '/a': { x: [1, 2] } },
      mcpServers: { other: { command: 'x' } },
    };
    const path = configFile(JSON.stringify(before, null, 2));
    expect(await writeClaudeCodeEntry(entry, path)).toBe('created');
    const after = { ...before, mcpServers: { other: { command: 'x' }, editmamei: written } };
    expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(after, null, 2));
  });

  it("keeps the file's own indent, line endings and final newline", async () => {
    const before = { a: 1, mcpServers: {} };
    const path = configFile(JSON.stringify(before, null, 4).replace(/\n/g, '\r\n') + '\r\n');
    await writeClaudeCodeEntry(entry, path);
    const after = { a: 1, mcpServers: { editmamei: written } };
    expect(readFileSync(path, 'utf8')).toBe(
      JSON.stringify(after, null, 4).replace(/\n/g, '\r\n') + '\r\n'
    );
  });

  it('sets the entry on the newer copy when Claude Code writes the file meanwhile', async () => {
    const path = configFile(JSON.stringify({ numStartups: 3 }, null, 2));
    let writes = 0;
    beforeReplace = (target) => {
      if (writes++ > 0) return;
      writeFileSync(target, JSON.stringify({ numStartups: 4, tipsHistory: { a: 1 } }, null, 2));
    };
    expect(await writeClaudeCodeEntry(entry, path)).toBe('created');
    expect(writes).toBe(2);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      numStartups: 4,
      tipsHistory: { a: 1 },
      mcpServers: { editmamei: written },
    });
  });

  it('gives up without replacing the file when it keeps changing, and leaves no temporary file', async () => {
    const path = configFile(JSON.stringify({ n: 0 }, null, 2));
    let n = 0;
    beforeReplace = (target) => writeFileSync(target, JSON.stringify({ n: ++n }, null, 2));
    await expect(writeClaudeCodeEntry(entry, path)).rejects.toThrow(/kept changing/);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ n });
    expect(readdirSync(join(path, '..'))).toEqual(['.claude.json']);
  });

  it('leaves the file alone when the entry is already there', async () => {
    const text = JSON.stringify({ mcpServers: { editmamei: written } });
    const path = configFile(text);
    expect(await writeClaudeCodeEntry(entry, path)).toBe('unchanged');
    expect(readFileSync(path, 'utf8')).toBe(text);
  });
});

/**
 * Save PhotoCraft's command catalogue: every command id with its parameters, as the installed
 * PhotoCraft lists them. The PhotoCraft step builder is checked against this file
 * (tests/editors/photocraft-contract.test.ts), so a step that names an id or parameter this
 * version doesn't have fails in CI, not in someone's window.
 *
 * Runs PhotoCraft headless (no window, no read or write roots): it only reads the catalogue.
 *
 *   npx tsx scripts/photocraft-commands.ts [path to photocraft-cli]
 *
 * Without a path it uses EDITMAMEI_PHOTOCRAFT_CLI, then the default install locations.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { defaultCliPath } from '../src/backends/photocraft/backend.js';

const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'tests',
  'fixtures',
  'photocraft',
  'commands.json'
);

function text(r: { content?: unknown }): string {
  const c = (r.content ?? []) as Array<{ type: string; text?: string }>;
  return c
    .filter((x) => x.type === 'text')
    .map((x) => x.text ?? '')
    .join('');
}

/**
 * The parameter names a command's documentation declares: every `"name":` in it. Nested object
 * keys come along too; the check only needs "is this a name PhotoCraft documents here".
 */
function paramNames(params: unknown): string[] {
  const doc = typeof params === 'string' ? params : JSON.stringify(params ?? '');
  return [...new Set([...doc.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"\s*:/g)].map((m) => m[1]))].sort();
}

async function main(): Promise<void> {
  const arg = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : undefined;
  const cli = arg ?? process.env.EDITMAMEI_PHOTOCRAFT_CLI ?? defaultCliPath(process.env);
  const env: Record<string, string> = {};
  for (const k of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA']) {
    if (process.env[k]) env[k] = process.env[k] as string;
  }
  const transport = new StdioClientTransport({
    command: cli,
    args: ['mcp', '--headless', '--no-gpu'],
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'editmamei-catalogue', version: '0' });
  await client.connect(transport);
  try {
    const version = client.getServerVersion?.();
    const listed = await client.callTool({ name: 'command_list', arguments: {} });
    const sc = (listed as { structuredContent?: unknown }).structuredContent;
    const listedRows = (sc ?? JSON.parse(text(listed))) as unknown;
    const commands = Array.isArray(listedRows)
      ? listedRows
      : ((listedRows as { commands?: unknown[] }).commands ?? []);
    if (!commands.length) throw new Error('command_list returned no commands');
    const rows = commands as Array<{ id: string; params?: unknown }>;
    const catalogue = Object.fromEntries(
      rows.map((c) => [c.id, paramNames(c.params)] as const).sort(([a], [b]) => a.localeCompare(b))
    );
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(
      OUT,
      JSON.stringify(
        { photocraft: version?.version ?? null, commands: catalogue },
        null,
        0
      ).replace(/\],"/g, '],\n"') + '\n'
    );
    console.log(`${rows.length} commands from ${version?.version ?? 'PhotoCraft'} -> ${OUT}`);
    const full = process.argv.indexOf('--full');
    if (full > 0 && process.argv[full + 1]) {
      writeFileSync(process.argv[full + 1], JSON.stringify(rows, null, 1));
    }
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

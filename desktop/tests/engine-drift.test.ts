// Checks the app's hand-kept lists against the engine's own source: tool names, argument names, the automation group.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DESCRIBED_ARGS } from '../src/lib/chat/describe';
import { FOCUSED_GIMP, FOCUSED_PS, isChatDenied, LOCAL_LIGHT_VIEWS, lightSchema } from '../src/lib/chat/tools';
import { SAVE_KEYS, saveKeysFromSchema } from '../src/lib/mindset-file';
import { FACET_TITLES, WORD_TITLES } from '../src/lib/mindsets';
import { TOOL_GROUPS } from '../../src/core/tool-groups';
import { TOOL_TIERS } from '../../src/core/tool-tiers';

const root = resolve(__dirname, '../..');
/** The private clone, when this checkout sits next to it. The Pro tools are defined only there. */
const proRoot = process.env.EDITMAMEI_PRO_SRC ?? resolve(root, '../desktop-pro');
const hasPro = existsSync(resolve(proRoot, 'src/tools/my-mindset-tools-pro.ts'));

/** Tools the engine offers only with Pro; the public source has no definition of them. */
const PRO_ONLY = new Set([
  'ps_plan_edit',
  'ps_find_mindset',
  'ps_review_edit',
  'ps_my_mindset',
  'ps_mark_up',
  'gimp_plan_edit',
  'gimp_find_mindset',
  'gimp_review_edit',
  'gimp_my_mindset'
]);

type Schema = { properties?: Record<string, unknown> };
async function ceSchemas(): Promise<Map<string, Schema>> {
  // A computed path keeps the type checker out of the engine's tool sources.
  const { ceFactories } = (await import(/* @vite-ignore */ resolve(root, 'src/modules/ce/index.ts'))) as {
    ceFactories: ((c: never, s: never) => { tool: { name: string; inputSchema: unknown } }[])[];
  };
  const out = new Map<string, Schema>();
  for (const f of ceFactories) {
    for (const d of f({} as never, {} as never)) out.set(d.tool.name, d.tool.inputSchema as Schema);
  }
  return out;
}

describe('the focused tool lists', () => {
  const known = (n: string) => n in TOOL_TIERS || PRO_ONLY.has(n);
  it.each([...FOCUSED_PS, ...FOCUSED_GIMP])('%s is a tool the engine has', (name) => {
    expect(known(name)).toBe(true);
  });

  it('the Pro-only names the app relies on are in the private tier table', () => {
    if (!hasPro) return;
    const src = readFileSync(resolve(proRoot, 'src/core/tool-tiers.ts'), 'utf8');
    for (const n of [...FOCUSED_PS, ...FOCUSED_GIMP].filter((x) => PRO_ONLY.has(x))) {
      if (n.startsWith('ps_')) expect(src).toContain(`${n}:`);
    }
  });
});

describe('plain-words card arguments', () => {
  const described = Object.entries(DESCRIBED_ARGS);

  it('lists every argument describe.ts reads', () => {
    const src = readFileSync(resolve(__dirname, '../src/lib/chat/describe.ts'), 'utf8');
    const read = new Set([...src.matchAll(/args\.(\w+)/g)].map((m) => m[1]));
    const listed = new Set(described.flatMap(([, a]) => a));
    for (const a of read) expect(listed.has(a), `argument "${a}" is read but not listed`).toBe(true);
  });

  it('every listed argument is one the engine tool takes', async () => {
    const schemas = await ceSchemas();
    let checked = 0;
    for (const [base, args] of described) {
      const schema = schemas.get(`ps_${base}`);
      if (!schema) continue; // a Pro tool or a GIMP-only name: checked below or by the GIMP bridge
      checked++;
      for (const a of args) expect(Object.keys(schema.properties ?? {}), `ps_${base} has no "${a}"`).toContain(a);
    }
    expect(checked).toBeGreaterThan(8);
  });
});

describe('the chat deny-list', () => {
  const automation = Object.entries(TOOL_GROUPS)
    .filter(([, g]) => g === 'automation')
    .map(([n]) => n);

  it('denies every tool in the engine automation group', () => {
    expect(automation.length).toBeGreaterThan(4);
    for (const n of automation) expect(isChatDenied(n), `${n} is not denied`).toBe(true);
  });

});

describe('the mindset answer keys', () => {
  it('the labels cover exactly the answer keys the fallback list has', () => {
    const labelled = [...FACET_TITLES, ...WORD_TITLES].map(([k]) => k).sort();
    expect([...SAVE_KEYS].sort()).toEqual(labelled);
  });

  it('match the answers ps_my_mindset takes', async () => {
    if (!hasPro) return;
    const mod = (await import(/* @vite-ignore */ resolve(proRoot, 'src/tools/my-mindset-tools-pro.ts'))) as {
      createMyMindsetTool: (deps: unknown) => { tool: { inputSchema: Schema } };
    };
    const def = mod.createMyMindsetTool({ tools: { mine: 'ps_my_mindset', plan: 'ps_plan_edit', set: 'ps_edit_set', addressing: 'document' }, own: {} });
    const schema = def.tool.inputSchema;
    expect([...saveKeysFromSchema(schema)].sort()).toEqual([...SAVE_KEYS].sort());
    const light = lightSchema(schema as Record<string, unknown>, LOCAL_LIGHT_VIEWS.ps_my_mindset);
    expect(Object.keys((light as Schema).properties ?? {}).sort()).toEqual(['name', 'op']);
  });
});

describe('the app command list', () => {
  it('every command the windows invoke is in APP_COMMANDS', () => {
    const rust = readFileSync(resolve(__dirname, '../src-tauri/build.rs'), 'utf8');
    const m = rust.match(/APP_COMMANDS[^=]*=\s*&\[([\s\S]*?)\];/);
    expect(m, 'APP_COMMANDS not found').not.toBeNull();
    const allowed = new Set([...m![1].matchAll(/"(\w+)"/g)].map((x) => x[1]));
    const used = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = resolve(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|svelte)$/.test(e.name)) {
          for (const x of readFileSync(p, 'utf8').matchAll(/invoke(?:<[^>]*>)?\(\s*['"](\w+)['"]/g)) used.add(x[1]);
        }
      }
    };
    walk(resolve(__dirname, '../src'));
    expect(used.size).toBeGreaterThan(10);
    for (const n of used) expect(allowed.has(n), `invoke('${n}') is not in APP_COMMANDS`).toBe(true);
  });
});

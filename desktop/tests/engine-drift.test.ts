// Checks the app's hand-kept lists against the engine's own source: tool names, argument names, the automation group.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DESCRIBED_ARGS } from '../src/lib/chat/describe';
import { chatTools, DEVELOP_NO_SIDECAR, FOLDER_CALLS, isChatDenied, LIST_FOLDER_TOOL, LOCAL_LIGHT_VIEWS, lightSchema, NOT_READ_ARGS, PATH_ARGS, READ_ARGS, READ_BY_NAME, sidecarUse, WRITE_ARGS, WRITE_BY_NAME } from '../src/lib/chat/tools';
import { buildCatalog, CORE_VERBS, EDITING_PARTS, VERB_FAMILY_INFO, verbFamilies } from '../src/lib/chat/families';
import { VERB_FAMILIES as VERB_FAMILY_LIST } from '../../src/verbs/verb-names';
import { HIDDEN_FOR_APP_PLANNING } from '../src/lib/chat/preplan';
import { deriveEdition } from '../src/lib/edition';
import { toolsOnPlan } from '../src/lib/gating';
import { mindsetTool, PRO_MARKERS, PRO_STUB_DESCRIPTION } from '../src/lib/tool-names';
import { FACET_TITLES, SAVE_KEYS, WORD_TITLES } from '../src/lib/mindsets';
import { TOOL_GROUPS } from '../../src/core/tool-groups';
import { TOOL_TIERS } from '../../src/core/tool-tiers';
import { ALL_VERB_NAMES, CORE_VERBS as HAND_WRITTEN, FAMILIES } from '../../src/verbs/catalog';
import { createVerbsModule } from '../../src/verbs/module';
import { createFolderTools } from '../../src/tools/folder-tools';
import { SMALL_TOOLS, toVerbCall } from '../src/lib/chat/small-tools';

const root = resolve(__dirname, '../..');

// A locked Pro tool is told from a working one by its description.
it('the engine still describes a locked Pro tool the way the app knows it', () => {
  const src = readFileSync(resolve(root, 'src/kernel/module-lifecycle.ts'), 'utf8');
  const literal = /const PRO_STUB_DESCRIPTION =\s*((?:'[^'\n]*'[\s+]*)+);/.exec(src)?.[1] ?? '';
  expect([...literal.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]).join('')).toBe(PRO_STUB_DESCRIPTION);
  expect(src).toContain('description: PRO_STUB_DESCRIPTION');
});

// Rust tells "both places are taken" by this code in what a failed `activate` prints (FULL_CODE in src-tauri/src/pro.rs).
it('the engine still names a license with no place left by the code the app looks for', () => {
  const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
  const code = /const FULL_CODE: &str = "([a-z_]+)"/.exec(read('desktop/src-tauri/src/pro.rs'))?.[1];
  expect(code).toBeTruthy();
  expect(read('src/license/polar-client.ts')).toMatch(new RegExp(`403,\\s+'${code}'`));
  expect(read('src/cli/activate.ts')).toContain('throw new Error(e.code');
  expect(read('src/cli/router.ts')).toContain('logger.error(`${subcommand} failed: ${msg}`)');
});
/** The Pro module source, when it sits next to this checkout or EDITMAMEI_PRO_SRC points at it. The Pro tools are defined only there. */
const proRoot = process.env.EDITMAMEI_PRO_SRC ?? resolve(root, '../desktop-pro-v2');
const hasPro = existsSync(resolve(proRoot, 'src/core/tool-tiers.ts'));

/** Tools the engine offers only with Pro; the public source has no definition of them. */
const PRO_ONLY = new Set(['ps_plan_edit', 'ps_my_mindset', 'ps_mark_up', 'gimp_plan_edit', 'gimp_my_mindset']);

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

/** Every Photoshop and GIMP engine tool's input schema. */
async function allSchemas(): Promise<Map<string, Schema>> {
  const out = await ceSchemas();
  const { gimpFactories } = (await import(/* @vite-ignore */ resolve(root, 'src/modules/gimp/index.ts'))) as {
    gimpFactories: ((g: never) => { tool: { name: string; inputSchema: unknown } }[])[];
  };
  for (const f of gimpFactories) for (const d of f({} as never)) out.set(d.tool.name, d.tool.inputSchema as Schema);
  return out;
}

/** Every verb the engine registers from the CE and GIMP tools (the Pro-supplied verbs have no source here), as tools/list shows it. */
async function verbSchemas(): Promise<Map<string, Schema & { _meta?: Record<string, unknown> }>> {
  const tools = await allSchemas();
  const specs = new Map([...tools].map(([name, inputSchema]) => [name, { name, description: name, inputSchema }]));
  const out = new Map<string, Schema & { _meta?: Record<string, unknown> }>();
  const host = {
    registerTools: (defs: { tool: { name: string; inputSchema: Schema; _meta?: Record<string, unknown> } }[]) => {
      for (const d of defs) out.set(d.tool.name, { ...d.tool.inputSchema, _meta: d.tool._meta });
    },
    // The list holds what the editors that are here can do. Photoshop's sign that it is comes from the server itself.
    hasTool: (n: string) => n === 'ps_ping' || specs.has(n),
    invokeTool: async () => ({ content: [] }),
    executeScript: async () => ({})
  };
  const mod = createVerbsModule({ spec: (n) => specs.get(n) as never });
  mod.register(host as never);
  mod.refresh();
  return out;
}

function sourceFiles(dir: string, pattern: RegExp, skip?: RegExp): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p, pattern, skip));
    else if (pattern.test(e.name) && !(skip && skip.test(e.name))) out.push(p);
  }
  return out;
}

describe('tool families', () => {
  // The guard that keeps tools from going missing: every verb the engine serves and the chat may offer is core or in a
  // family the chat lists, so the model always sees it in the catalog.
  it('every engine verb the chat may offer is core or in a family it lists', async () => {
    const verbs = await verbSchemas();
    const tools = [...verbs].map(([name, spec]) => ({
      name,
      description: '',
      inputSchema: {},
      family: spec._meta?.['editmamei/family'] as string | undefined,
    }));
    const catalog = buildCatalog(chatTools(tools), { verbFamilies: verbFamilies(tools) });
    const missing = chatTools(tools)
      .map((t) => t.name)
      .filter((n) => !catalog.core.has(n) && !catalog.familyOf.has(n));
    expect(missing).toEqual([]);
    expect(catalog.families.map((f) => f.id)).toEqual(expect.arrayContaining(['photos', 'adjustments', 'selections', 'design', 'mindsets']));
  });

  it('gives every Editing verb a part, host-only verbs included, so none loads under "More editing"', () => {
    const parted = new Set(EDITING_PARTS.flatMap((p) => p.verbs));
    const editing = VERB_FAMILY_LIST.filter(([, f]) => f === 'editing').map(([n]) => n);
    expect(editing.filter((n) => !parted.has(n)), 'give these a part in EDITING_PARTS (families.ts)').toEqual([]);
    for (const n of parted) expect(editing, `${n} is not an Editing verb`).toContain(n);
  });

  it("lists the engine's families with the engine's titles and purposes, in its order", () => {
    expect(VERB_FAMILY_INFO.map(({ id, title, purpose }) => ({ id, title, purpose }))).toEqual(
      Object.values(FAMILIES).map(({ id, title, purpose }) => ({ id, title, purpose }))
    );
  });

  it.skipIf(!hasPro)('the Pro-only names the app relies on are in the Pro tier table', () => {
    const src = readFileSync(resolve(proRoot, 'src/core/tool-tiers.ts'), 'utf8');
    for (const n of [...HIDDEN_FOR_APP_PLANNING].filter((x) => x.startsWith('ps_'))) expect(src).toContain(`${n}:`);
  });
});

// The verbs module lists the mindset verbs with nothing behind them, so the app must not take a listed verb for a working one.
describe('the verbs without the Pro module', () => {
  it('read as Free, with no mindset tool, though the mindset verbs are listed', async () => {
    const names = [...(await verbSchemas()).keys()];
    expect(names).toEqual(expect.arrayContaining(['my_mindset', 'plan_edit']));
    for (const t of PRO_MARKERS) expect(names).not.toContain(t);
    expect(deriveEdition(names, { activated: false, entitled: false })).toBe('free');
    expect(mindsetTool((n) => names.includes(n))).toBeNull();
  });

  it('leave the chat no verb whose every use needs Pro', async () => {
    const names = [...(await verbSchemas()).keys()];
    const allPro = HAND_WRITTEN.filter((v) => v.ops.length > 0 && v.ops.every((o) => o.tier === 'pro')).map((v) => v.name);
    expect(allPro).toEqual(expect.arrayContaining(['plan_edit', 'my_mindset', 'edit_set', 'warp_layer']));
    const listed = chatTools(names.map((name) => ({ name, description: '', inputSchema: {}, family: 'help' })));
    const offered = toolsOnPlan(listed, 'free').map((t) => t.name);
    expect(offered.filter((n) => allPro.includes(n))).toEqual([]);
    expect(offered).toContain('open_photo');
  });
});

describe('the verb surface lists', () => {
  const known = new Set(ALL_VERB_NAMES);
  it('every core verb the chat always loads is a verb the engine defines, and Help is a family it defines', () => {
    for (const n of CORE_VERBS.filter((x) => x !== 'list_folder')) expect(known.has(n), `${n} is not an engine verb`).toBe(true);
    expect(Object.keys(FAMILIES)).toContain('help');
  });

  it('the engine puts a family on each verb it lists, which is how the app tells the surface', async () => {
    const verbs = await verbSchemas();
    expect(verbs.size).toBeGreaterThan(30);
    for (const [name, spec] of verbs) expect(spec._meta?.['editmamei/family'], name).toBeTruthy();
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
      if (!schema) continue; // a Pro tool or a GIMP-only name
      checked++;
      for (const a of args) expect(Object.keys(schema.properties ?? {}), `ps_${base} has no "${a}"`).toContain(a);
    }
    expect(checked).toBeGreaterThan(8);
  });
});

describe('the folder listing', () => {
  it('a folder grant knows every argument it takes, and the card reads only ones it takes', () => {
    const [def] = createFolderTools();
    const takes = Object.keys(def.tool.inputSchema.properties ?? {}).sort();
    const { reads, other } = FOLDER_CALLS[LIST_FOLDER_TOOL];
    expect([...reads, ...other].sort()).toEqual(takes);
    expect(takes).toEqual(expect.arrayContaining(DESCRIBED_ARGS.list_folder));
  });

  it('a folder grant knows every argument of place_image', () => {
    const verb = HAND_WRITTEN.find((v) => v.name === 'place_image')!;
    const { reads, other } = FOLDER_CALLS.place_image;
    expect(new Set([...reads, ...other])).toEqual(new Set([...Object.keys(verb.input.properties ?? {}), 'document', 'editor']));
  });
});

describe('the chat deny-list', () => {
  const automation = Object.entries(TOOL_GROUPS)
    .filter(([, g]) => g === 'automation')
    .map(([n]) => n);

  it('denies every tool in the engine automation group but the two built-in recipes', () => {
    expect(automation.length).toBeGreaterThan(4);
    const offered = automation.filter((n) => !isChatDenied(n));
    expect(offered.sort()).toEqual(['apply_look', 'product_shot']);
  });

  // Tools are moving to names without an editor prefix (make_video, make_sound). A script, action or batch tool renamed
  // that way no longer matches the ps_/gimp_ shape, so it is denied only through the automation group: this fails until
  // it is in the group (and in the Rust gate's list, which gate.rs tests against the same group).
  it('every tool shaped like a script, action or batch runner is in the automation group, prefix or not', async () => {
    const SHAPE = /(execute_script|run_script|play_action|list_actions|batch|sequence|template_)/;
    const names = new Set([...Object.keys(TOOL_TIERS), ...Object.keys(TOOL_GROUPS), ...(await allSchemas()).keys()]);
    if (hasPro) {
      const pro = readFileSync(resolve(proRoot, 'src/core/tool-tiers.ts'), 'utf8');
      for (const m of pro.matchAll(/^\s*'?([a-z][a-z0-9_]*)'?\s*:/gm)) names.add(m[1]);
    }
    const shaped = [...names].filter((n) => SHAPE.test(n.replace(/^(ps|gimp)_/, '')));
    expect(shaped.length).toBeGreaterThan(4);
    for (const n of shaped) {
      expect(TOOL_GROUPS[n as keyof typeof TOOL_GROUPS] === 'automation' || isChatDenied(n), `${n} runs scripts, actions or batches but is not denied`).toBe(true);
    }
  });
});

describe('ps_plan_edit', () => {
  it.skipIf(!hasPro)('has the ops and the parameters the chat reads and the card describes', async () => {
    const mod = (await import(/* @vite-ignore */ resolve(proRoot, 'src/tools/mindset-tools-pro.ts'))) as {
      createMindsetTools: (deps: unknown) => { tool: { inputSchema: Schema & { properties: Record<string, { enum?: string[] }> } } }[];
    };
    const [def] = mod.createMindsetTools({
      tools: { plan: 'ps_plan_edit', mine: 'ps_my_mindset', set: 'ps_edit_photo_set', open: 'ps_open_document', addressing: 'document' },
      answers: { compareLine: () => '' },
      own: {}
    });
    const props = def.tool.inputSchema.properties;
    expect(props.op.enum).toEqual(['find', 'plan', 'review']);
    // The verb's `document` is this tool's `id`.
    for (const a of DESCRIBED_ARGS.plan_edit) expect(Object.keys(props), `ps_plan_edit has no "${a}"`).toContain(a === 'document' ? 'id' : a);
  });
});

describe('the mindset answer keys', () => {
  it('the labels cover exactly the answer keys the fallback list has', () => {
    const labelled = [...FACET_TITLES, ...WORD_TITLES].map(([k]) => k).sort();
    expect([...SAVE_KEYS].sort()).toEqual(labelled);
  });

  it.skipIf(!hasPro)('match the answers ps_my_mindset takes', async () => {
    const mod = (await import(/* @vite-ignore */ resolve(proRoot, 'src/tools/my-mindset-tools-pro.ts'))) as {
      createMyMindsetTool: (deps: unknown) => { tool: { inputSchema: Schema } };
    };
    const def = mod.createMyMindsetTool({ tools: { mine: 'ps_my_mindset', plan: 'ps_plan_edit', set: 'ps_edit_photo_set', addressing: 'document' }, own: {} });
    const schema = def.tool.inputSchema;
    const answerKeys = Object.keys(schema.properties ?? {}).filter((k) => !['op', 'name', 'from', 'default', 'panel'].includes(k));
    expect(answerKeys.sort()).toEqual([...SAVE_KEYS].sort());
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
    // `invoke(...)` directly, and `call(...)` where a function takes invoke as a parameter (connect.ts).
    const call = /\b(?:invoke|call)(?:<[^>]*>)?\(\s*['"]([a-z]+(?:_[a-z]+)+)['"]/g;
    for (const f of sourceFiles(resolve(__dirname, '../src'), /\.(ts|svelte)$/)) {
      for (const x of readFileSync(f, 'utf8').matchAll(call)) used.add(x[1]);
    }
    expect(used.size).toBeGreaterThan(10);
    for (const n of used) expect(allowed.has(n), `invoke('${n}') is not in APP_COMMANDS`).toBe(true);
  });
});

describe('file path arguments', () => {
  it('every verb argument that can name a file is a read, a write or listed as not a file', async () => {
    const verbs = await verbSchemas();
    expect(verbs.size).toBeGreaterThan(30);
    for (const [tool, schema] of verbs) {
      const writes = new Set([...WRITE_BY_NAME, ...(WRITE_ARGS[tool] ?? [])]);
      for (const [arg, spec] of Object.entries(schema.properties ?? {})) {
        if (arg === 'editor_options') continue; // read through effectiveArgs
        const fileLike = READ_BY_NAME.includes(arg) || writes.has(arg) || /_(path|file)$/.test(arg);
        if (!fileLike) continue;
        const classified = (READ_ARGS[tool] ?? []).includes(arg) || writes.has(arg) || (NOT_READ_ARGS[tool] ?? []).includes(arg) || READ_BY_NAME.includes(arg);
        expect(classified, `${tool}.${arg} is not classified`).toBe(true);
        const type = (spec as { type?: unknown }).type;
        if (READ_BY_NAME.includes(arg) && !(NOT_READ_ARGS[tool] ?? []).includes(arg)) {
          expect(['string', 'array', 'object', undefined], `${tool}.${arg} is read as a path but is a ${String(type)}`).toContain(Array.isArray(type) ? type[0] : type);
          expect((spec as { enum?: unknown }).enum, `${tool}.${arg} is a fixed choice, not a file`).toBeUndefined();
          // A layer, a path or a selection that goes by its name.
          expect(String((spec as { description?: unknown }).description), `${tool}.${arg} is a name, not a file`).not.toMatch(/\bby (its )?name\b/i);
        }
      }
    }
    // The verbs that save a file say so, and the ones that read one name it.
    expect(WRITE_ARGS.export_photo).toContain('file_path');
    expect(verbs.get('export_photo')?.properties).toHaveProperty('file_path');
    for (const [tool, arg] of [['open_photo', 'file_path'], ['place_image', 'file_path'], ['develop', 'file_path'], ['replace_sky', 'sky_file'], ['add_effect', 'file_path'], ['add_effect', 'lut'], ['add_adjustment', 'lut']]) {
      // develop and replace_sky come from tools the public source may not carry.
      if (!verbs.has(tool) && ['develop', 'replace_sky'].includes(tool)) continue;
      expect(verbs.get(tool)?.properties, `${tool} has no ${arg}`).toHaveProperty(arg);
    }
    for (const [tool, args] of Object.entries(NOT_READ_ARGS)) {
      const props = verbs.get(tool)?.properties;
      if (!props) continue;
      for (const a of args) expect(Object.keys(props), `${tool} has no "${a}"`).toContain(a);
    }
  });

  it('every develop op is known to write a settings file beside a raw photo, or not to', () => {
    const ops = HAND_WRITTEN.find((v) => v.name === 'develop')!.ops.map((o) => o.name);
    expect([...ops].sort()).toEqual([...DEVELOP_NO_SIDECAR, 'adjust_file', 'open_raw'].sort());
    const use = (op: string) => sidecarUse('develop', { op, file_path: '/a/b.dng', exposure: 1 })?.use ?? null;
    for (const op of ops) expect(use(op), op).toBe(DEVELOP_NO_SIDECAR.has(op) ? null : 'changes');
  });

  it('every argument that can name a file is a read, a write or listed as not a file', async () => {
    const schemas = await allSchemas();
    expect(schemas.size).toBeGreaterThan(60);
    for (const [tool, schema] of schemas) {
      const writes = new Set([...WRITE_BY_NAME, ...(WRITE_ARGS[tool] ?? [])]);
      for (const [arg, spec] of Object.entries(schema.properties ?? {})) {
        const fileLike = READ_BY_NAME.includes(arg) || writes.has(arg) || /_(path|file)$/.test(arg);
        if (!fileLike) continue;
        const classified =
          (READ_ARGS[tool] ?? []).includes(arg) || READ_BY_NAME.includes(arg) || writes.has(arg) || (NOT_READ_ARGS[tool] ?? []).includes(arg);
        expect(classified, `${tool}.${arg} is not classified as a read, a write or not a file`).toBe(true);
        // A read argument must hold paths: a string, or a list or map of them. Anything else is listed as not a file.
        const type = (spec as { type?: unknown }).type;
        if (READ_BY_NAME.includes(arg) && !(NOT_READ_ARGS[tool] ?? []).includes(arg)) {
          expect(['string', 'array', 'object', undefined], `${tool}.${arg} is read as a path but is a ${String(type)}`).toContain(
            Array.isArray(type) ? type[0] : type
          );
          expect((spec as { enum?: unknown }).enum, `${tool}.${arg} is a fixed choice, not a file`).toBeUndefined();
        }
      }
    }
    // Every "not a file" entry names an argument the tool really has.
    for (const [tool, args] of Object.entries(NOT_READ_ARGS)) {
      const props = schemas.get(tool)?.properties;
      if (!props) continue;
      for (const a of args) expect(Object.keys(props), `${tool} has no "${a}"`).toContain(a);
    }
  });

  // A save the chat does not know as one runs unasked in "all" mode, wherever it points. So any argument that names where
  // a file is saved must be a save the chat checks: by name in every tool (WRITE_BY_NAME), or listed for its tool.
  const SAVE_NAME =
    /^(out|output|dest|destination|filename|file_name|save_to|save_as)$|^(out|output|dest|destination|target|save|export)_?(path|file|folder|dir|filename)s?$/;
  const SAVE_WORDS = /\b(save[sd]?|saving|writes?|written|exports?|exported)\b/i;
  // Arguments the pattern matches that name no file, each pinned to its one tool (or Pro source file), with the reason.
  const NOT_SAVES: Record<string, string> = {
    'gimp_modify_selection.output': 'the name of a saved selection (a channel) inside the open image, not a file',
    'modify_selection.output': 'the verb form of gimp_modify_selection.output: a saved selection name, not a file',
    'modify_selection.save_as': 'the saved selection the result goes to, by name: a channel in the open image, not a file'
  };
  const PRO_NOT_SAVES: Record<string, string> = {
    'src/tools/gimp-selection-tools.ts:output': 'hydrated copy of the CE gimp_modify_selection.output above',
    'src/tools/selection-tools.ts:output': "an output schema's field (the result selection's name), not an input",
    'src/tools/select-face-feature-tools-pro.ts:save_as': "an enum: keep the result as the 'selection' or a 'channel'",
    'src/tools/select-subject-instance-tools-pro.ts:save_as': "an enum: keep the result as the 'selection' or a 'channel'"
  };

  it('the save patterns match what they are meant to catch', () => {
    for (const n of ['out', 'output', 'dest', 'destination', 'filename', 'file_name', 'save_to', 'save_as', 'output_path', 'export_folder']) {
      expect(SAVE_NAME.test(n), n).toBe(true);
    }
    for (const n of ['target', 'fade_out', 'output_format', 'path']) expect(SAVE_NAME.test(n), n).toBe(false);
    expect(SAVE_WORDS.test('Where the PNG is saved.')).toBe(true);
    expect(SAVE_WORDS.test('Writes the result to this file.')).toBe(true);
    expect(SAVE_WORDS.test('The picture to open.')).toBe(false);
  });

  it('every argument a verb saves a file through is a save the chat checks', async () => {
    const verbs = await verbSchemas();
    const missed: string[] = [];
    for (const [tool, schema] of verbs) {
      if (isChatDenied(tool)) continue;
      const writes = new Set([...WRITE_BY_NAME, ...(WRITE_ARGS[tool] ?? [])]);
      for (const [arg, spec] of Object.entries(schema.properties ?? {})) {
        const s = spec as { type?: unknown; description?: unknown };
        const type = Array.isArray(s.type) ? s.type[0] : s.type;
        if (type === 'boolean' || type === 'number' || type === 'integer') continue;
        const pathy = /(^|_)(path|file|folder|dir)s?$/.test(arg);
        const save = SAVE_NAME.test(arg) || (pathy && SAVE_WORDS.test(String(s.description ?? '')));
        const read = (READ_ARGS[tool] ?? []).includes(arg) || (READ_BY_NAME.includes(arg) && !(NOT_READ_ARGS[tool] ?? []).includes(arg));
        if (save && !writes.has(arg) && !read && !NOT_SAVES[`${tool}.${arg}`]) missed.push(`${tool}.${arg}`);
      }
    }
    expect(missed, 'list these in WRITE_BY_NAME or WRITE_ARGS (src/lib/chat/tools.ts)').toEqual([]);
  });

  it('every argument a CE or GIMP tool saves a file through is a save the chat checks', async () => {
    const schemas = await allSchemas();
    const missed: string[] = [];
    for (const [tool, schema] of schemas) {
      if (isChatDenied(tool)) continue;
      const writes = new Set([...WRITE_BY_NAME, ...(WRITE_ARGS[tool] ?? [])]);
      for (const [arg, spec] of Object.entries(schema.properties ?? {})) {
        const s = spec as { type?: unknown; description?: unknown };
        const type = Array.isArray(s.type) ? s.type[0] : s.type;
        if (type === 'boolean' || type === 'number' || type === 'integer') continue;
        const pathy = /(^|_)(path|file|folder|dir)s?$/.test(arg);
        const save = SAVE_NAME.test(arg) || (pathy && SAVE_WORDS.test(String(s.description ?? '')));
        const read = (READ_ARGS[tool] ?? []).includes(arg) || (READ_BY_NAME.includes(arg) && !(NOT_READ_ARGS[tool] ?? []).includes(arg));
        if (save && !writes.has(arg) && !read && !NOT_SAVES[`${tool}.${arg}`]) missed.push(`${tool}.${arg}`);
      }
    }
    expect(missed, 'list these in WRITE_BY_NAME or WRITE_ARGS (src/lib/chat/tools.ts)').toEqual([]);
  });

  it.skipIf(!hasPro)('every save-named argument in the Pro source is a save the chat checks', () => {
    const found: string[] = [];
    for (const dir of ['src/tools', 'src/modules/pro']) {
      for (const f of sourceFiles(resolve(proRoot, dir), /\.ts$/, /\.test\.ts$/)) {
        const rel = relative(proRoot, f).split(sep).join('/');
        for (const m of readFileSync(f, 'utf8').matchAll(/^\s+([a-z][a-z0-9_]*)\s*:\s*\{/gm)) {
          if (SAVE_NAME.test(m[1])) found.push(`${rel}:${m[1]}`);
        }
      }
    }
    expect(found.length).toBeGreaterThan(0);
    const listed = new Set([...WRITE_BY_NAME, ...Object.values(WRITE_ARGS).flat()]);
    const missed = found.filter((k) => !listed.has(k.slice(k.lastIndexOf(':') + 1)) && !PRO_NOT_SAVES[k]);
    expect([...new Set(missed)], 'list these in WRITE_BY_NAME or WRITE_ARGS (src/lib/chat/tools.ts)').toEqual([]);
  });

  it('every field the engine checks as a local path is one the chat treats as a path', () => {
    const fields = new Set<string>();
    const check = /(?:requireLocal(?:Image)?Path|checkOutputPath|localPathProblem)\(\s*['"](\w+)['"]/g;
    for (const f of sourceFiles(resolve(root, 'src'), /\.ts$/, /\.test\.ts$/)) {
      for (const m of readFileSync(f, 'utf8').matchAll(check)) fields.add(m[1]);
    }
    expect(fields.size).toBeGreaterThan(3);
    for (const f of fields) expect(PATH_ARGS, `the engine checks "${f}" as a local path`).toContain(f);
  });
});

describe('small tools', () => {
  /** A full call to a small tool: every setting at its first allowed value. */
  const sample = (settings: Record<string, Record<string, unknown>>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(settings).map(([k, s]) => {
        if (Array.isArray(s.enum)) return [k, s.enum[0]];
        const items = s.items as { type?: string; properties?: Record<string, Record<string, unknown>> } | undefined;
        if (items?.type === 'object') return [k, [sample(items.properties ?? {})]];
        if (s.type === 'array') return [k, [[0, 0], [10, 0], [10, 10]]];
        if (s.type === 'string') return [k, '#3a7bd5'];
        return [k, typeof s.minimum === 'number' ? Math.max(s.minimum, 1) : 1];
      })
    );

  it('each call a verb the engine defines, with settings the verb takes and an op, type or mode it knows', async () => {
    const verbs = await verbSchemas();
    let checked = 0;
    for (const [name, tool] of Object.entries(SMALL_TOOLS)) {
      const call = toVerbCall({ id: 'c', name, args: sample(tool.settings) });
      expect(call.invalid, name).toBeUndefined();
      // The tools for whole pieces are the Pro module's, under names of their own.
      expect([...ALL_VERB_NAMES, ...PRO_MARKERS], `${name} calls ${call.name}`).toContain(call.name);
      const schema = verbs.get(call.name) as { properties?: Record<string, { enum?: unknown[] }> } | undefined;
      // A verb only the Pro module supplies has no source here.
      if (!schema?.properties) continue;
      for (const [arg, value] of Object.entries(call.args)) {
        const prop = schema.properties[arg];
        expect(prop, `${name}: ${call.name} takes "${arg}"`).toBeDefined();
        if (['op', 'type', 'mode'].includes(arg) && Array.isArray(prop?.enum)) expect(prop.enum, `${name}: ${call.name} ${arg}=${String(value)}`).toContain(value);
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });
});

// Chat evaluation: runs the app's own chat loop, prompt and tool selection against a live engine and Photoshop.
// EVAL_PROVIDER=editmamei-ai (default) or anthropic.
// Tools load by family, as in the app (families.ts); EVAL_LABEL names the run in the results (default "families").
// EVAL_PHASE=tools  lists the core and each family, with their sizes (no network).
// EVAL_PHASE=ps     opens, exports and closes a copy of the photo (no model).
// EVAL_PHASE=count  Anthropic only: the first request's size, from the free token counter.
// EVAL_PHASE=live   runs the requests against the provider, capped by EVAL_BUDGET dollars across reruns (ledger.json).
import { it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolInfo } from '../../src/lib/engine.svelte';
import { chatTools, toolSpecsForView, toolView, planRefuses, readPaths, writePaths, insideFolder } from '../../src/lib/chat/tools';
import { buildCatalog, catalogText, LOAD_TOOLS, loadedTools, toolsNow, verbFamilies, type ToolCatalog } from '../../src/lib/chat/families';
import { isVerbSurface } from '../../src/lib/chat/verbs';
import { systemPrompt, noteModeChange } from '../../src/lib/chat/prompt';
import { workDirLine, workFolderLine, exportDirLine } from '../../src/lib/chat/workdir';
import { anthropicProvider, anthropicBody, type AnthropicIO } from '../../src/lib/chat/anthropic';
import { openaiProvider, promptCacheFor, EDITMAMEI_AI_BASE, EDITMAMEI_AI_MAX_IMAGES, type OpenAIIO } from '../../src/lib/chat/openai';
import { HIDDEN_FOR_APP_PLANNING, MINDSET_PROMPT, MINDSET_TOOL, MINDSET_TOOL_SPEC, MINDSET_TOOL_SPEC_VERBS, PLAN_VERB, planWithMindset, plannerOf } from '../../src/lib/chat/preplan';
import { runTurn, METERED_MAX_FAILURES, METERED_MAX_STEPS, type ToolRun } from '../../src/lib/chat/loop';
import { outcomeFromResult } from '../../src/lib/chat/results';
import type { ChatMsg, Provider, ToolCall, ToolSpec } from '../../src/lib/chat/types';
import { REQUESTS, type EvalRequest } from './requests';

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Set ${k}.`);
  return v;
};
const PHASE = env('EVAL_PHASE', 'tools');
const PROVIDER = env('EVAL_PROVIDER', 'editmamei-ai') as 'editmamei-ai' | 'anthropic';
const EMAI = PROVIDER === 'editmamei-ai';
const ENGINE = env('EVAL_ENGINE');
const HOME = env('EVAL_HOME');
const OUT = env('EVAL_OUT');
const MODEL = env('EVAL_MODEL', EMAI ? 'editmamei-ai' : 'claude-sonnet-5-5');
const LABEL = env('EVAL_LABEL', 'families');
const ONLY = process.env.EVAL_REQUESTS?.split(',');
const BUDGET = Number(env('EVAL_BUDGET', '2'));
/** The app's caps: Editmamei AI gets the metered ones; other providers a backstop for the evaluation. */
const MAX_STEPS = EMAI ? METERED_MAX_STEPS : Number(env('EVAL_MAX_STEPS', '15'));
/**
 * Dollars per million tokens, as EVAL_PRICE="input,cache write,cache read,output"; Sonnet 5.5's list price by default. Only
 * a stand-in between checks for a provider that reports its own balance (Editmamei AI), whose balance is the truth.
 */
const PRICE = (() => {
  const [input, write, read, output] = env('EVAL_PRICE', '2,2.5,0.1,10').split(',').map(Number);
  if (![input, write, read, output].every((n) => Number.isFinite(n) && n >= 0)) throw new Error('EVAL_PRICE takes four numbers.');
  return { input, write, read, output };
})();

const WORK = join(OUT, 'work');
const SAVED = join(OUT, 'saved');
for (const d of [OUT, WORK, SAVED, join(OUT, 'transcripts')]) mkdirSync(d, { recursive: true });

async function startEngine(): Promise<{ client: Client; tools: ToolInfo[] }> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENGINE],
    env: { ...getDefaultEnvironment(), USERPROFILE: HOME, HOME },
    stderr: 'ignore'
  });
  const client = new Client({ name: 'editmamei-chat-eval', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
  const listed = await client.listTools();
  const tools = listed.tools.map((t) => ({
    name: t.name,
    description: t.description ?? '',
    inputSchema: (t.inputSchema ?? { type: 'object' }) as Record<string, unknown>,
    ...(typeof t._meta?.['editmamei/family'] === 'string' ? { family: t._meta['editmamei/family'] as string } : {}),
    annotations: {
      readOnlyHint: t.annotations?.readOnlyHint,
      destructiveHint: t.annotations?.destructiveHint,
      openWorldHint: t.annotations?.openWorldHint
    }
  }));
  return { client, tools };
}

interface Setup {
  system: string;
  catalog: ToolCatalog;
  /** The engine tool the app plans with (Editmamei AI), or null. */
  planner: string | null;
}

/** What runLoop in chat.svelte.ts builds for this provider. */
function chatSetup(tools: ToolInfo[]): Setup {
  const offered = chatTools(tools, { photoshopFound: true });
  let specs = EMAI ? toolSpecsForView(offered, toolView('saved', true, true)) : toolSpecsForView(offered, toolView('hosted', false, false));
  const planner = EMAI ? plannerOf((n) => tools.some((t) => t.name === n)) : null;
  const appPlans = !!planner && specs.some((t) => HIDDEN_FOR_APP_PLANNING.has(t.name));
  if (appPlans)
    specs = [...specs.filter((t) => !HIDDEN_FOR_APP_PLANNING.has(t.name)), planner === PLAN_VERB ? MINDSET_TOOL_SPEC_VERBS : MINDSET_TOOL_SPEC];
  const verbs = isVerbSurface(tools);
  const catalog = buildCatalog(specs, {
    gimp: false,
    extraCore: appPlans ? [MINDSET_TOOL] : [],
    verbFamilies: verbs ? verbFamilies(tools) : undefined
  });
  const system =
    systemPrompt({ canSeeImages: true, editor: verbs ? null : 'Photoshop' }) +
    `\n\n${catalogText(catalog)}` +
    (appPlans ? `\n\n${MINDSET_PROMPT}` : '') +
    `\n\n${workDirLine(WORK)}\n\n${workFolderLine('')}\n\n${exportDirLine(SAVED)}`;
  return { system, catalog, planner: appPlans ? planner : null };
}

// ---------- the spending ledger ----------

interface Ledger {
  spent: number;
  calls: number;
  /** Editmamei AI: the account balance before the first paid call; spending is measured against it. */
  startBalance?: number;
}
const LEDGER = join(OUT, 'ledger.json');
const ledger: Ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : { spent: 0, calls: 0 };
const saveLedger = () => writeFileSync(LEDGER, JSON.stringify(ledger, null, 2));

/** One model request's tokens: uncached input, cache writes, cache reads, output. */
interface Round {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  cost: number;
  ms: number;
  model?: string;
}
const listCost = (r: Omit<Round, 'cost' | 'ms'>) =>
  (r.input * PRICE.input + r.cacheWrite * PRICE.write + r.cacheRead * PRICE.read + r.output * PRICE.output) / 1e6;

class BudgetStop extends Error {}

/** From EVAL_KEY_FILE (a file holding only the key), else ANTHROPIC_API_KEY. Never printed. */
let key: string | undefined;
const KEY = () => (key ??= process.env.EVAL_KEY_FILE ? readFileSync(process.env.EVAL_KEY_FILE, 'utf8').trim() : env('ANTHROPIC_API_KEY'));
const anthropicHeaders = (betas?: string[]) => ({
  'x-api-key': KEY(),
  'anthropic-version': '2023-06-01',
  'content-type': 'application/json',
  ...(betas?.length ? { 'anthropic-beta': betas.join(',') } : {})
});

async function emaiBalance(): Promise<number> {
  const res = await fetch(`${EDITMAMEI_AI_BASE}/balance`, { headers: { authorization: `Bearer ${KEY()}` } });
  const json = (await res.json()) as { balance_usd?: number };
  if (!res.ok || typeof json.balance_usd !== 'number') throw new Error(`Editmamei AI balance: status ${res.status}.`);
  return json.balance_usd;
}

/** For Editmamei AI the balance it reports is the measure; the price table is only a stand-in between checks. */
async function syncSpent(): Promise<void> {
  if (!EMAI) return;
  const now = await emaiBalance();
  ledger.startBalance ??= now;
  // Any other use of the same account in the meantime counts too, which only makes the cap stricter.
  ledger.spent = Math.max(0, ledger.startBalance - now);
  saveLedger();
}

function guard(worstCase: number) {
  if (ledger.spent + worstCase > BUDGET) throw new BudgetStop(`Budget: $${ledger.spent.toFixed(3)} spent, the next request could pass $${BUDGET}.`);
}

function record(rounds: Round[], r: Omit<Round, 'cost'>) {
  const round = { ...r, cost: listCost(r) };
  rounds.push(round);
  ledger.spent += round.cost;
  ledger.calls++;
  saveLedger();
}

/** The app's Rust transports, in Node: same headers, errors worded as the app words them. */
function anthropicIO(rounds: Round[], worstCase: () => number): AnthropicIO {
  return {
    async chat(_id, body, signal) {
      const { betas, ...rest } = body as { betas?: string[] };
      guard(worstCase());
      const t0 = Date.now();
      const res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: anthropicHeaders(betas), body: JSON.stringify(rest), signal });
      const json = (await res.json()) as {
        usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
        model?: string;
        error?: { message?: string };
      };
      const u = json.usage;
      if (u) {
        record(rounds, {
          input: u.input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          ms: Date.now() - t0,
          ...(json.model ? { model: json.model } : {})
        });
      }
      if (!res.ok) throw new Error(`Anthropic answered with status ${res.status}. ${json.error?.message ?? ''}`);
      return json;
    }
  };
}

function emaiIO(rounds: Round[], worstCase: () => number): OpenAIIO {
  return {
    async chat(_id, _providerId, body, signal) {
      guard(worstCase());
      const t0 = Date.now();
      const res = await fetch(`${EDITMAMEI_AI_BASE}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${KEY()}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
      });
      const json = (await res.json().catch(() => ({}))) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
        error?: { message?: string };
      };
      const u = json.usage;
      if (u) {
        const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
        record(rounds, { input: (u.prompt_tokens ?? 0) - cached, cacheWrite: 0, cacheRead: cached, output: u.completion_tokens ?? 0, ms: Date.now() - t0 });
      }
      if (!res.ok) throw new Error(`The provider answered with status ${res.status}. ${json.error?.message ?? ''}`);
      return json;
    }
  };
}

// ---------- phases ----------

it('chat evaluation', async () => {
  const { client, tools } = await startEngine();
  try {
    if (PHASE === 'tools') return phaseTools(tools);
    if (PHASE === 'ps') return await phasePhotoshop(client);
    if (PHASE === 'count') return await phaseCount(tools);
    if (PHASE === 'live') return await phaseLive(client, tools);
    throw new Error(`Unknown EVAL_PHASE ${PHASE}.`);
  } finally {
    await client.close();
  }
});

function phaseTools(tools: ToolInfo[]) {
  const { system, catalog, planner } = chatSetup(tools);
  const chars = (names: string[]) => JSON.stringify(catalog.specs.filter((s) => names.includes(s.name))).length;
  const core = toolsNow(catalog, new Set());
  const report = {
    provider: PROVIDER,
    engineTools: tools.length,
    chatTools: catalog.specs.length,
    allToolChars: JSON.stringify(catalog.specs).length,
    systemChars: system.length,
    planner,
    core: { tools: core.map((s) => s.name), chars: JSON.stringify(core).length },
    families: catalog.families.map((f) => ({ id: f.id, tools: f.tools, chars: chars(f.tools), each: Object.fromEntries(f.tools.map((n) => [n, chars([n])])) }))
  };
  writeFileSync(join(OUT, `tools-${PROVIDER}.json`), JSON.stringify(report, null, 2));
}

async function countTokens(body: Record<string, unknown>): Promise<number> {
  const res = await fetch('https://api.anthropic.com/v1/messages/count_tokens', { method: 'POST', headers: anthropicHeaders(), body: JSON.stringify(body) });
  const json = (await res.json()) as { input_tokens?: number; error?: { message?: string } };
  if (!res.ok || typeof json.input_tokens !== 'number') throw new Error(`count_tokens: ${res.status} ${json.error?.message ?? ''}`);
  return json.input_tokens;
}

async function phaseCount(tools: ToolInfo[]) {
  if (EMAI) throw new Error('The free token counter is Anthropic only; Editmamei AI sizes come from the first round of each live run.');
  const sizes: Record<string, unknown> = { model: MODEL };
  const { system, catalog } = chatSetup(tools);
  const specs = toolsNow(catalog, new Set());
  const body = anthropicBody(MODEL, { system, messages: [{ role: 'user', text: 'hi' }], tools: specs }, new Set());
  const withTools = await countTokens({ model: body.model, system: body.system, messages: body.messages, tools: body.tools });
  const noTools = await countTokens({ model: body.model, system: body.system, messages: body.messages });
  sizes[LABEL] = { tools: specs.length, hiTokens: withTools, toolTokens: withTools - noTools };
  writeFileSync(join(OUT, 'sizes.json'), JSON.stringify(sizes, null, 2));
}

// ---------- Photoshop ----------

const textOf = (r: { content?: unknown; structuredContent?: unknown }) => outcomeFromResult(r).text;

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args }, { timeout: 180_000 });
  if (r.isError) throw new Error(`${name} failed: ${textOf(r).slice(0, 400)}`);
  return r;
}

/** Opens a fresh copy of the photo; its document id ("ps:123") is the one the run is held to. Throws (stopping the run) on any doubt. */
async function openCopy(client: Client, tag: string): Promise<{ id: string; path: string }> {
  const name = `eval-${tag}.jpg`;
  const path = join(WORK, name);
  copyFileSync(env('EVAL_PHOTO'), path);
  const opened = await call(client, 'open_photo', { editor: 'photoshop', file_path: path });
  const id = ((opened.structuredContent ?? {}) as { document?: unknown }).document;
  if (typeof id !== 'string' || !/^ps:\d+$/.test(id)) throw new Error(`Opened ${path} but got no Photoshop document id.`);
  return { id, path };
}

async function exportAndClose(client: Client, id: string, out: string): Promise<string[]> {
  const problems: string[] = [];
  try {
    await call(client, 'export_photo', { document: id, file_path: out, overwrite: true, long_edge_px: 1024 });
  } catch (e) {
    problems.push(`export: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    await call(client, 'close_photo', { document: id, save: false });
  } catch (e) {
    problems.push(`close: ${e instanceof Error ? e.message : String(e)}`);
  }
  return problems;
}

/** No model: opens a copy, exports it and closes it, to prove the document handling before anything is spent. */
async function phasePhotoshop(client: Client) {
  await call(client, 'status', {});
  const doc = await openCopy(client, 'check');
  const problems = await exportAndClose(client, doc.id, join(OUT, 'check-after.jpg'));
  if (problems.length) throw new Error(problems.join(' | '));
}

/** What a run may not do: touch any document but its own, or read or write outside the evaluation's folder. */
function outOfBounds(c: ToolCall, docId: string): string | null {
  const a = c.args as Record<string, unknown>;
  if (c.name === 'close_photo') return 'the evaluation closes the document itself';
  if (typeof a.document === 'string' && a.document !== docId) return 'only the test document may be edited';
  const paths = [...(readPaths(c.name, a) ?? []), ...(writePaths(c.name, a) ?? [])];
  for (const p of paths) if (!insideFolder(p, OUT)) return `a path outside the evaluation folder: ${p}`;
  return null;
}

// ---------- live runs ----------

interface RunResult {
  provider: string;
  mode: string;
  request: string;
  end: string;
  rounds: number;
  toolCalls: { name: string; error: boolean; text?: string }[];
  unknownTools: number;
  /** load_tools calls, and calls to a tool whose family was not loaded yet (each loads it). */
  loadCalls: number;
  autoLoads: number;
  /** The families loaded by the end, by label. */
  loadedFamilies: string[];
  declined: string[];
  planRefused: number;
  usedLikely: boolean | null;
  tokens: { input: number; cacheWrite: number; cacheRead: number; output: number; firstPrompt: number };
  cost: number;
  msFirstText: number | null;
  msTotal: number;
  answeredBy: string[];
  finalText: string;
  after?: string;
  note?: string;
}

async function runOne(client: Client, tools: ToolInfo[], req: EvalRequest, prefixGuess: number): Promise<RunResult> {
  const { system, catalog, planner } = chatSetup(tools);
  const tag = `${PROVIDER}-${LABEL}-${req.id}`;
  const doc = await openCopy(client, tag);
  const rounds: Round[] = [];
  // The next request at its worst: the whole context uncached, plus a long reply.
  const worstCase = () => {
    const last = rounds.at(-1);
    const ctx = last ? last.input + last.cacheWrite + last.cacheRead + 8000 : prefixGuess;
    return (ctx * PRICE.write + (EMAI ? 4000 : 16000) * PRICE.output) / 1e6;
  };
  const base: Provider = EMAI
    ? openaiProvider(emaiIO(rounds, worstCase), {
        providerId: 'editmamei-ai',
        model: MODEL,
        sendsImages: true,
        sendsFiles: false,
        maxImages: EDITMAMEI_AI_MAX_IMAGES,
        cache: promptCacheFor(EDITMAMEI_AI_BASE, MODEL)
      })
    : anthropicProvider(anthropicIO(rounds, worstCase), MODEL);
  const history: ChatMsg[] = [{ role: 'user', text: req.text }];
  if (req.mode === 'plan') noteModeChange(history, 'plan');
  const declined: string[] = [];
  let planRefused = 0;
  const t0 = Date.now();
  let msFirstText: number | null = null;
  let end = 'error';
  const notes: string[] = [];
  const engineCall = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    client.callTool({ name, arguments: args }, { timeout: 180_000, ...(signal ? { signal } : {}) });
  try {
    end = await runTurn(
      history,
      {
        provider: {
          ...base,
          complete: async (r) => {
            const reply = await base.complete(r);
            if (msFirstText === null && reply.text.trim()) msFirstText = Date.now() - t0;
            return reply;
          }
        },
        system,
        tools: [],
        catalog,
        maxSteps: MAX_STEPS,
        ...(EMAI ? { maxFailures: METERED_MAX_FAILURES } : {}),
        runTool: async (c: ToolCall, signal: AbortSignal): Promise<ToolRun> => {
          if (c.name === MINDSET_TOOL) {
            if (!planner) throw new Error(`"${c.name}" is not available in the chat.`);
            return planWithMindset(c.args, planner, (n, a) => engineCall(n, a, signal));
          }
          if (planRefuses(tools.find((t) => t.name === c.name), req.mode, req.mode)) {
            planRefused++;
            throw new Error(`Plan mode is on, so "${c.name}" was not run: it can change the photo. Describe this step in the plan instead; the user switches to Edit to carry it out.`);
          }
          return outcomeFromResult(await engineCall(c.name, c.args, signal));
        },
        // Approvals are "allow all" (the app's default); only the evaluation's own bounds are refused.
        needsApproval: (c) => (outOfBounds(c, doc.id) ? { destructive: true, everyTime: true } : null),
        approve: async (c) => {
          declined.push(`${c.name}: ${outOfBounds(c, doc.id)}`);
          return false;
        }
      },
      new AbortController().signal
    );
  } catch (e) {
    notes.push(e instanceof Error ? e.message : String(e));
  }
  const budgetErr = history.find((m) => m.role === 'assistant' && m.error?.includes('Budget:'));
  if (budgetErr && budgetErr.role === 'assistant') {
    end = 'budget';
    notes.push(budgetErr.error!);
  }
  const msTotal = Date.now() - t0;
  const after = join(OUT, `${tag}-after.jpg`);
  const problems = await exportAndClose(client, doc.id, after);
  notes.push(...problems);
  await syncSpent();

  const toolMsgs = history.filter((m): m is Extract<ChatMsg, { role: 'tool' }> => m.role === 'tool');
  const names = toolMsgs.map((m) => m.name);
  const sum = (k: 'input' | 'cacheWrite' | 'cacheRead' | 'output') => rounds.reduce((n, r) => n + r[k], 0);
  writeFileSync(
    join(OUT, 'transcripts', `${tag}.json`),
    JSON.stringify(history.map((m) => ('images' in m && m.images?.length ? { ...m, images: `[${m.images.length} image(s)]` } : m)), null, 2)
  );
  const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant') as { text?: string; error?: string } | undefined;
  return {
    provider: PROVIDER,
    mode: LABEL,
    request: req.id,
    end,
    rounds: rounds.length,
    toolCalls: toolMsgs.map((m) => ({ name: m.name, error: m.isError, ...(m.isError ? { text: m.text.slice(0, 240) } : {}) })),
    unknownTools: toolMsgs.filter((m) => m.text.startsWith('Unknown tool')).length,
    loadCalls: names.filter((n) => n === LOAD_TOOLS).length,
    autoLoads: toolMsgs.filter((m) => m.name !== LOAD_TOOLS && /^"[^"]+" was not run: its family/.test(m.text)).length,
    loadedFamilies: catalog.families.filter((f) => f.tools.some((n) => loadedTools(history, catalog).has(n))).map((f) => f.label),
    declined,
    planRefused,
    usedLikely: req.likely ? req.likely.some((n) => names.includes(n)) : null,
    tokens: {
      input: sum('input'),
      cacheWrite: sum('cacheWrite'),
      cacheRead: sum('cacheRead'),
      output: sum('output'),
      firstPrompt: rounds[0] ? rounds[0].input + rounds[0].cacheWrite + rounds[0].cacheRead : 0
    },
    cost: rounds.reduce((n, r) => n + r.cost, 0),
    msFirstText,
    msTotal,
    answeredBy: [...new Set(rounds.map((r) => r.model ?? MODEL))],
    finalText: (lastAssistant?.text || lastAssistant?.error || '').slice(0, 2000),
    ...(problems.some((p) => p.startsWith('export')) ? {} : { after }),
    ...(notes.length ? { note: notes.join(' | ') } : {})
  };
}

async function phaseLive(client: Client, tools: ToolInfo[]) {
  // Nothing is sent unless Photoshop answers and the spending so far is known.
  await call(client, 'status', {});
  await syncSpent();
  const sizes = existsSync(join(OUT, 'sizes.json')) ? JSON.parse(readFileSync(join(OUT, 'sizes.json'), 'utf8')) : {};
  const RESULTS = join(OUT, `results-${PROVIDER}.json`);
  const results: RunResult[] = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, 'utf8')) : [];
  const done = new Set(results.map((r) => `${r.mode}-${r.request}`));
  const prefix = (sizes[LABEL]?.hiTokens as number | undefined) ?? 40_000;
  for (const req of REQUESTS.filter((r) => !ONLY || ONLY.includes(r.id))) {
    if (done.has(`${LABEL}-${req.id}`)) continue;
    const r = await runOne(client, tools, req, prefix);
    results.push(r);
    writeFileSync(RESULTS, JSON.stringify(results, null, 2));
    console.log(`${PROVIDER} ${LABEL} ${req.id}: ${r.end}, ${r.rounds} rounds, $${r.cost.toFixed(3)} at list price; spent $${ledger.spent.toFixed(3)} of $${BUDGET}`);
    if (r.end === 'budget') break;
  }
}

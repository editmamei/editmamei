/**
 * `editmamei migrate --scan <file or folder> [...]`: help people move their own files to the verbs.
 *
 * Lists every old tool name (ps_*, gimp_*, pc_*, also as mcp__editmamei__ps_*) in the given files
 * (instructions, settings, scripts, saved step lists, notes) with the verb that replaces it.
 * Permission rules that name an old tool come first: they stop matching when the names change.
 * Reads only; never edits them.
 *
 * Old names keep working inside run_steps, so nothing here is required; it saves people the work
 * of finding them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { coveringVerb, legacyToVerb } from '../verbs/legacy.js';

export interface MigrateOptions {
  json?: boolean;
  scan?: string[];
  /** Test hook. */
  out?: (s: string) => void;
}

/**
 * An old tool name wherever it stands: bare (`ps_select`), as a client's MCP name
 * (`mcp__editmamei__ps_select`), or after a slash (`editmamei/ps_select`). An underscore may come
 * before it; a letter or digit may not.
 */
const OLD_NAME = /(?<![A-Za-z0-9])(?:ps|gimp|pc)_[a-z][a-z0-9_]*/g;
const SCAN_EXT = new Set([
  '.md',
  '.mdc',
  '.txt',
  '.json',
  '.jsonc',
  '.ndjson',
  '.yaml',
  '.yml',
  '.toml',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.py',
  '.ps1',
  '.sh',
  '',
]);
const MAX_SCAN_BYTES = 2 * 1024 * 1024;

/** A permission rule's list, in a client's settings (Claude Code: permissions.allow/ask/deny). */
export type RuleKind = 'deny' | 'ask' | 'allow';

export interface ScanHit {
  file: string;
  line: number;
  name: string;
  verb?: string;
  /** Set when the name stands in a permission rule: the rule stops matching once names change. */
  rule?: RuleKind;
}

/** Every permission rule string in a parsed settings file, by the list it is in. */
function permissionRules(body: unknown): Map<string, RuleKind> {
  const rules = new Map<string, RuleKind>();
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 8) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const perms = o.permissions as Record<string, unknown> | undefined;
    if (perms && typeof perms === 'object') {
      for (const kind of ['deny', 'ask', 'allow'] as const) {
        const list = perms[kind];
        if (!Array.isArray(list)) continue;
        for (const r of list) if (typeof r === 'string' && !rules.has(r)) rules.set(r, kind);
      }
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(body, 0);
  return rules;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function scanFiles(paths: string[]): ScanHit[] {
  const hits: ScanHit[] = [];
  const visit = (p: string, depth: number) => {
    let st;
    try {
      st = statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      // Skip dependency and git folders found while walking; a folder the person names is scanned.
      if (depth > 6 || (depth > 0 && /^(node_modules|\.git)$/.test(basename(p)))) return;
      for (const e of readdirSync(p)) visit(join(p, e), depth + 1);
      return;
    }
    if (!SCAN_EXT.has(extname(p).toLowerCase()) || st.size > MAX_SCAN_BYTES) return;
    const text = readFileSync(p, 'utf8');
    const rules = extname(p).toLowerCase() === '.json' ? permissionRules(parseJson(text)) : null;
    text.split(/\r?\n/).forEach((line, i) => {
      for (const m of line.matchAll(OLD_NAME)) {
        const verb = legacyToVerb(m[0]);
        if (verb === undefined && coveringVerb(m[0]) === undefined) continue;
        let rule: RuleKind | undefined;
        for (const [r, kind] of rules ?? []) {
          if (r.includes(m[0]) && line.includes(JSON.stringify(r))) rule = kind;
        }
        hits.push({ file: p, line: i + 1, name: m[0], verb, ...(rule ? { rule } : {}) });
      }
    });
  };
  for (const p of paths) visit(p, 0);
  return hits;
}

const RULE_EFFECT: Record<RuleKind, (verb: string) => string> = {
  deny: (v) => `no longer blocks ${v}; add the same rule for ${v}`,
  ask: (v) => `no longer asks before ${v}; add the same rule for ${v}`,
  allow: (v) => `no longer allows ${v} without asking; add the same rule for ${v}`,
};

/** What a scan prints: permission rules first (deny, then ask, then allow), then other mentions. */
export function formatScan(hits: ScanHit[]): string {
  if (!hits.length) return 'No old tool names found.\n';
  let out = '';
  const rules = hits.filter((h) => h.rule);
  if (rules.length) {
    out += 'Permission rules that name old tools. They stop matching when the names change:\n';
    for (const kind of ['deny', 'ask', 'allow'] as const) {
      for (const h of rules.filter((r) => r.rule === kind)) {
        const verb = h.verb ?? coveringVerb(h.name) ?? '?';
        out += `  ${h.file}:${h.line}  ${kind} ${h.name}  ->  ${RULE_EFFECT[kind](verb)}\n`;
      }
    }
    out += '\n';
  }
  const rest = hits.filter((h) => !h.rule);
  for (const h of rest) {
    out += `${h.file}:${h.line}  ${h.name}  ->  ${h.verb ?? '(keeps its name for now)'}\n`;
  }
  out +=
    `\n${hits.length} mention(s)` +
    (rules.length ? `, ${rules.length} in permission rules` : '') +
    '. These files are only read, never changed. Old names still run inside run_steps.\n';
  return out;
}

export async function runMigrate(opts: MigrateOptions = {}): Promise<number> {
  const out = opts.out ?? ((s: string) => process.stdout.write(s));
  if (!opts.scan?.length) {
    out('Usage: editmamei migrate --scan <file or folder> [...] [--json]\n');
    return 2;
  }
  const hits = scanFiles(opts.scan);
  out(opts.json ? `${JSON.stringify({ hits }, null, 2)}\n` : formatScan(hits));
  return 0;
}

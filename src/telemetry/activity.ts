/**
 * Small, pure helpers for the telemetry client's wire fields: mapping the connected MCP
 * client's self-reported name to a fixed enum, coercing a semver-ish version string to its
 * leading major, bounding a parsed major to a wire-safe range, and reading the boot-time
 * platform facts (Node major, CPU arch, OS major). Also what a verb call is counted under,
 * including the class run_steps names for its failed steps.
 *
 * Content-free by construction: every value here is an enum token or a small integer, never
 * a free-text string.
 *
 * The tool-activity classification used for `edits_ok` / `kept_work` lives in
 * `src/core/tool-activity.ts` (it names every tool, Pro tools included, so it sits with the
 * other tool inventories that the CE build's Pro-name scan exempts) and is re-exported here
 * for the telemetry client. Its sync and exhaustiveness rules are documented there.
 */

export {
  READ_ONLY_TOOLS,
  KEPT_WORK_TOOLS,
  MUTATING_TOOLS,
  RECIPE_TOOLS,
  MAX_CALL_ITEMS,
  itemsFromResult,
} from '../core/tool-activity.js';
import { wrapperVerbs } from '../verbs/catalog.js';
import { ALL_ERROR_CLASSES, NO_ERROR_TEXT_CLASS, classifyError } from '../utils/session-log.js';

/**
 * The MCP clients telemetry can name. The server accepts exactly this list (the telemetry Worker's
 * `CLIENTS`), so a value is added there and deployed before a release sends it.
 */
export const CLIENTS = [
  'claude_desktop',
  'claude_code',
  'cursor',
  'windsurf',
  'vscode',
  'visual_studio',
  'jetbrains',
  'xcode_copilot',
  'copilot_cli',
  'codex',
  'gemini_cli',
  'cline',
  'roo_code',
  'kilo_code',
  'continue',
  'zed',
  'goose',
  'opencode',
  'crush',
  'amp',
  'factory',
  'amazon_q',
  'kiro',
  'antigravity',
  'warp',
  'lm_studio',
  'cherry_studio',
  'raycast',
  'librechat',
  'jan',
  'lobehub',
  'chatgpt',
  'editmamei_desktop',
  'other',
] as const;

export type ClientToken = (typeof CLIENTS)[number];

const has =
  (...parts: string[]) =>
  (n: string): boolean =>
    parts.some((p) => n.includes(p));
/** A whole word: not inside a longer run of letters or digits. */
const word =
  (...words: string[]) =>
  (n: string): boolean =>
    words.some((w) => new RegExp(`(^|[^a-z0-9])${w}([^a-z0-9]|$)`).test(n));
/** The name's first word. */
const first =
  (w: string) =>
  (n: string): boolean =>
    new RegExp(`^${w}([^a-z0-9]|$)`).test(n);

/**
 * Ordered rules, first match wins. The order resolves names that contain another client's:
 * `claude-code` before `claude`, `cursor-vscode` before `vscode`, the JetBrains and Xcode Copilot
 * names before the Copilot CLI's, `roo-cline` before `cline`, `opencode` and `Kilo-Code` before any
 * `code` rule. No rule matches a bare `code` or `cli`, which too many names contain. Short names
 * match as whole words, or only as the name's first word. The Editmamei Desktop app's own chat
 * (`editmamei-desktop`) comes first, ahead of every other app's rule.
 */
const CLIENT_RULES: readonly (readonly [ClientToken, (n: string) => boolean])[] = [
  ['editmamei_desktop', has('editmamei-desktop', 'editmamei_desktop')],
  ['claude_code', has('claude-code', 'claude_code', 'claudecode')],
  ['claude_desktop', has('claude')],
  ['cursor', has('cursor')],
  ['windsurf', has('windsurf')],
  ['jetbrains', has('jetbrains', 'junie')],
  ['xcode_copilot', has('xcode')],
  [
    'copilot_cli',
    (n) => has('github-copilot-developer')(n) || word('copilot-cli', 'copilot cli')(n),
  ],
  ['kilo_code', has('kilo')],
  ['roo_code', has('roo-code', 'roo code', 'roocode', 'roo-cline')],
  ['cline', has('cline')],
  ['codex', has('codex')],
  ['gemini_cli', has('gemini')],
  ['amazon_q', has('q-dev-cli', 'amazon q', 'amazon-q', 'amazonq')],
  ['kiro', word('kiro')],
  ['continue', word('continue')],
  ['opencode', has('opencode')],
  ['antigravity', has('antigravity')],
  [
    'vscode',
    (n) =>
      has(
        'vscode',
        'visual studio code',
        'visual-studio-code',
        'visual_studio_code',
        'visualstudiocode',
        'code-oss'
      )(n) || word('vs code')(n),
  ],
  ['visual_studio', has('visual studio', 'visual-studio', 'visualstudio')],
  ['zed', word('zed')],
  ['goose', word('goose')],
  ['amp', (n) => has('amp-mcp-client', 'sourcegraph')(n) || first('amp')(n)],
  ['crush', word('crush')],
  ['factory', (n) => word('factory-cli', 'factory droid')(n) || first('factory')(n)],
  ['warp', word('warp')],
  ['lm_studio', has('lm studio', 'lm-studio', 'lmstudio')],
  ['cherry_studio', has('cherry')],
  ['raycast', has('raycast')],
  ['librechat', has('librechat')],
  ['jan', first('jan')],
  ['lobehub', has('lobehub', 'lobe-chat', 'lobechat')],
  ['chatgpt', has('chatgpt')],
];

/**
 * Map the MCP client's self-reported `name` (from the `initialize` handshake, or a 2026-07-28
 * request's client info) to the fixed list above, never the raw string. Calibrated against the
 * names clients report, among them `claude-ai` (Claude Desktop), `claude-code`, `cursor-vscode`,
 * `Visual Studio Code`, `codex-mcp-client`, `gemini-cli-mcp-client`, `Cline` and `@cline/core`.
 */
export function mapClientName(name: string | undefined): ClientToken {
  if (name === undefined) return 'other';
  const n = name.toLowerCase();
  for (const [client, matches] of CLIENT_RULES) if (matches(n)) return client;
  return 'other';
}

/** The leading integer of a semver-ish string ("2.1.170" -> 2), or null when unparseable. */
export function parseMajor(version: string | undefined): number | null {
  if (version === undefined) return null;
  const m = /^(\d+)/.exec(version.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Clamp a parsed major version to a plausible, wire-safe range, discarding anything outside
 * it. The server's field specs (NODE_MAJOR/OS_MAJOR: 0..999; CLIENT_MAJOR: 0..9999) reject an
 * out-of-range int outright and 400 the whole batch — a garbled or hostile input must never
 * reach the wire as a huge or negative integer that could take a batch down with it. Returns
 * null when `n` is null or falls outside `[0, max]`.
 */
export function boundMajor(n: number | null, max: number): number | null {
  return n !== null && Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}

/** The running Node.js major version, from `process.versions.node`, or `null` when unparseable. */
export function nodeMajor(): number | null {
  return parseMajor(process.versions.node);
}

/** `process.arch`, narrowed to the three buckets telemetry cares about. */
export function archToken(): 'x64' | 'arm64' | 'other' {
  if (process.arch === 'x64') return 'x64';
  if (process.arch === 'arm64') return 'arm64';
  return 'other';
}

/**
 * Coerce a platform + `os.release()` string to a human OS major version. `platform` and
 * `release` are passed in (rather than read from `node:os` directly) so tests can inject
 * both without depending on the test host's real OS.
 *
 *   - win32: `os.release()` is `<major>.<minor>.<build>` (e.g. "10.0.22631"). Windows 11
 *     reports the SAME major.minor as Windows 10 and is distinguished only by build number
 *     — build >= 22000 means 11, otherwise the leading major (10) stands.
 *   - darwin: `os.release()` is the Darwin kernel version. Through Darwin 24 (macOS 13-15)
 *     the marketing major is the Darwin major minus 9 (24 -> 15, 23 -> 14, 22 -> 13); Apple
 *     broke that mapping at Darwin 25 (macOS 26 "Tahoe"), so from there it's Darwin major
 *     plus 1 instead (25 -> 26).
 *   - other: the leading integer of `release` (e.g. a Linux kernel version).
 *
 * Returns null when `release` doesn't parse.
 */
export function osMajor(platform: string, release: string): number | null {
  if (platform === 'win32') {
    const parts = release.split('.');
    const major = Number(parts[0]);
    if (!Number.isFinite(major)) return null;
    const build = Number(parts[2]);
    return Number.isFinite(build) && build >= 22000 ? 11 : major;
  }
  if (platform === 'darwin') {
    const m = /^(\d+)/.exec(release);
    if (!m) return null;
    const darwinMajor = Number(m[1]);
    return darwinMajor <= 24 ? darwinMajor - 9 : darwinMajor + 1;
  }
  const m = /^(\d+)/.exec(release);
  return m ? Number(m[1]) : null;
}

/** Editors a verb call can name on its usage event (the `editor` field). */
export const TELEMETRY_EDITORS = ['photoshop', 'gimp', 'photocraft'] as const;
export type TelemetryEditor = (typeof TELEMETRY_EDITORS)[number];

/** Verb refusal codes (VerbErrorCode) sent as the call's error class: fixed tokens. */
const VERB_ERROR_CLASSES: ReadonlySet<string> = new Set([
  'bad_input',
  'needs_pro',
  'not_on_this_host',
  'editor_unavailable',
  'unsupported_op',
  'unsupported_field',
  'no_document',
  'ambiguous_document',
  'edit_failed',
  'renamed',
]);

const VERB_NAMES: ReadonlySet<string> = new Set(wrapperVerbs());

/** Every class run_steps may name for its failed steps: fixed tokens only. */
const STEP_ERROR_CLASSES: ReadonlySet<string> = new Set([
  ...ALL_ERROR_CLASSES,
  ...VERB_ERROR_CLASSES,
]);

export interface VerbCallFacts {
  editor?: TelemetryEditor;
  error_class?: string;
  /** The refusal carries the name of an older tool it wrapped. Never sent. */
  wrapped_tool?: boolean;
}

/**
 * Text classes that don't replace `edit_failed`: two name no cause, and the input ones would
 * count the verb's own bad call to a wrapped tool as the person's refused request.
 */
const KEPT_AS_EDIT_FAILED: ReadonlySet<string> = new Set([
  'other',
  'ps_op_failed',
  'invalid_argument',
  'schema_validation',
  'unknown_discriminator',
]);

/**
 * The class a failed verb call is counted under. The verb's own code wins, except `edit_failed`
 * on a wrapped tool's failure (`must`), which only says a step failed: there the class read from
 * the tool's message is used when it names a cause.
 */
export function failedCallClass(verb: VerbCallFacts, textClass: string | null): string | null {
  if (verb.error_class === 'edit_failed' && verb.wrapped_tool) {
    return textClass && !KEPT_AS_EDIT_FAILED.has(textClass) ? textClass : verb.error_class;
  }
  return verb.error_class ?? textClass;
}

/**
 * What a verb call's own result says for telemetry: the editor it was routed to, and on a
 * refusal its fixed code (for run_steps, the class its failed steps share). Read from
 * structuredContent and kept only when it is one of the fixed values above; never anything else
 * from the result. Empty for any tool that isn't a verb.
 */
export function verbCallFacts(
  tool: string,
  result: { structuredContent?: unknown } | undefined
): VerbCallFacts {
  if (!VERB_NAMES.has(tool)) return {};
  const sc = result?.structuredContent as
    { editor?: unknown; code?: unknown; tool?: unknown; error_class?: unknown } | undefined;
  const editor = (TELEMETRY_EDITORS as readonly unknown[]).includes(sc?.editor)
    ? (sc!.editor as TelemetryEditor)
    : undefined;
  let code = typeof sc?.code === 'string' && VERB_ERROR_CLASSES.has(sc.code) ? sc.code : undefined;
  if (
    !code &&
    tool === 'run_steps' &&
    typeof sc?.error_class === 'string' &&
    STEP_ERROR_CLASSES.has(sc.error_class)
  ) {
    code = sc.error_class;
  }
  return {
    ...(editor ? { editor } : {}),
    ...(code ? { error_class: code } : {}),
    ...(typeof sc?.tool === 'string' ? { wrapped_tool: true } : {}),
  };
}

/** A failed step's class: what the step is counted under when called on its own. */
export function stepErrorClass(
  tool: string,
  result: { content?: unknown; structuredContent?: unknown }
): string {
  const blocks = Array.isArray(result.content) ? result.content : [];
  const first = (blocks as { type?: unknown; text?: unknown }[]).find((c) => c.type === 'text');
  const text = first ? String(first.text) : undefined;
  return failedCallClass(verbCallFacts(tool, result), classifyError(text)) ?? NO_ERROR_TEXT_CLASS;
}

/**
 * The `via` of a nested call: the verb the client called, or `other` when the outer tool is not a
 * verb. Undefined for a call the client made itself (no outer tool).
 */
export function nestedVia(outer: string | null): string | undefined {
  if (outer === null) return undefined;
  return VERB_NAMES.has(outer) ? outer : 'other';
}

/** Refusal codes whose result names the fields at fault. */
const FIELD_REFUSALS: ReadonlySet<string> = new Set(['unsupported_field', 'bad_input']);
/** Most fields one refused call reports; the server's pattern allows exactly this many. */
export const MAX_REFUSED_FIELDS = 8;
/** A field name as the server accepts it. */
const FIELD_TOKEN_RE = /^[a-z][a-z0-9_]{0,47}$/;

/**
 * The fields a refused call named, for its usage event: comma-separated, deduplicated, at most
 * MAX_REFUSED_FIELDS. A name goes out only when `isKnownField` says some tool's schema declares it;
 * any other (a name the model made up is free text) goes as `other`. Undefined when the refusal is
 * not about fields or names none.
 */
export function refusedFields(
  errorClass: string | null,
  result: { structuredContent?: unknown } | undefined,
  isKnownField: (name: string) => boolean
): string | undefined {
  if (errorClass === null || !FIELD_REFUSALS.has(errorClass)) return undefined;
  const raw = (result?.structuredContent as { fields?: unknown } | undefined)?.fields;
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const name of raw) {
    const token =
      typeof name === 'string' && FIELD_TOKEN_RE.test(name) && isKnownField(name) ? name : 'other';
    if (!out.includes(token)) out.push(token);
    if (out.length === MAX_REFUSED_FIELDS) break;
  }
  return out.length ? out.join(',') : undefined;
}

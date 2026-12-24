// "Report a problem": what goes in a report, and the calls that send or save it. The window gathers the
// diagnostics and the optional picture; Rust adds the install id, version and platform, checks the limits, and is
// the only code that sends (to an address it holds) or writes the file.
import { invoke } from '@tauri-apps/api/core';
import { isAccountModel } from '../chat/account-ai';
import { EDITMAMEI_AI_MODEL, isEditmameiAiBase } from '../chat/openai';
import type { AiSettings } from '../chat/settings.svelte';
import { parseJsonOutput, type CliOutput, type SettingsFile, type StatusReport } from '../cli';
import { chatTarget, type KindToken } from '../telemetry';
import { scrubDeep, scrubText } from './scrub';
import type { AppError } from './app-errors';

export const KINDS = [
  { id: 'bug', label: 'Something is not working' },
  { id: 'crash', label: 'The app closed or froze' },
  { id: 'confusing', label: 'Something is confusing' },
  { id: 'idea', label: 'An idea or a wish' }
] as const;
export type Kind = (typeof KINDS)[number]['id'];

export const MAX_DESCRIPTION = 5_000;
/** Below the server's 256 KB, so JSON escaping on the way cannot push a report over. */
export const MAX_DIAGNOSTICS_BYTES = 200 * 1024;
const LOG_LINES = 200;

/** What Rust adds to every report (and whether offline mode is on). */
export interface ReportMeta {
  install_id: string;
  app_version: string;
  os: string;
  arch: string;
  offline: boolean;
}

export interface Screenshot {
  type: 'image/png' | 'image/jpeg';
  data: string;
}

/** What the window hands to Rust. Rust refuses any other field. */
export interface Draft {
  kind: Kind;
  description: string;
  contact_email?: string;
  diagnostics?: Record<string, unknown>;
  screenshot?: Screenshot;
}

/**
 * Which AI the chat is set to. A provider the person added by address reads 'other' and a model they named themselves
 * reads 'custom': the address and the name are theirs and stay here.
 */
export interface ChatFacts {
  /** The choice is a model that is switched on; false also when no model was ever added, null while the app still looks. */
  ready: boolean | null;
  provider: string | null;
  model: string | null;
  mode: 'plan' | 'edit';
}

/** `publicName` is the rule for a model's name (`publicModelName`); null from it leaves the name out. */
export async function chatFacts(
  s: Pick<AiSettings, 'provider' | 'editmameiModel' | 'anthropicModel' | 'ollamaModel'>,
  saved: { base_url: string; model: string } | undefined,
  ready: ChatFacts['ready'],
  mode: ChatFacts['mode'],
  publicName: (kind: KindToken, model: string) => Promise<string | null>
): Promise<ChatFacts> {
  if (s.provider === 'editmamei') return { ready, provider: 'editmamei-ai', model: s.editmameiModel, mode };
  const target = chatTarget(s, saved);
  if (!target?.model) return { ready, provider: target?.kind ?? null, model: null, mode };
  if (s.provider === 'openai-compatible' && saved && isEditmameiAiBase(saved.base_url)) {
    const ours = saved.model === EDITMAMEI_AI_MODEL || isAccountModel(saved.model);
    return { ready, provider: 'editmamei-ai-key', model: ours ? saved.model : 'custom', mode };
  }
  return { ready, provider: target.kind, model: await publicName(target.kind, target.model), mode };
}

/**
 * The app's state as the diagnostics carry it. `buildDiagnostics` picks what is sent, and the privacy policy names it
 * (docs/privacy.md, "Problem reports"): a new value here needs its place there first.
 */
export interface AppFacts {
  version: string;
  screen: string;
  engine: {
    status: string;
    error: string;
    server_version: string;
    tool_count: number;
    editor: string;
    photoshop_found: boolean | null;
    panels: boolean | null;
  };
  /** The plan the screens show ('unknown' while the engine starts), and whether the engine lists Pro's tools (null unless it runs). */
  plan: { shown: 'free' | 'pro' | 'unknown'; pro_tools_listed: boolean | null };
  /** 'unreadable' when the settings file is damaged: the engine then answers with stand-ins nobody chose. */
  settings: SettingsFile | 'unreadable' | null;
  chat: ChatFacts;
  status: StatusReport | null;
  log: string[];
  errors: AppError[];
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

/** The license as states only: never the key, not even its masked form, and the day of the last check rather than the time. */
function licenseFacts(l: StatusReport['license']): Record<string, unknown> {
  return {
    key_present: l.activated,
    status: l.status ?? null,
    entitled: l.entitled,
    reason: l.reason,
    last_checked: l.last_validated_at?.slice(0, 10) ?? null
  };
}

/**
 * The diagnostics object: the app's facts and the engine's own cleaned-up bundle, scrubbed, and trimmed (oldest log
 * lines first) until it fits the size cap.
 */
export function buildDiagnostics(app: AppFacts, engineBundle: unknown): Record<string, unknown> {
  const status = app.status;
  const diag = {
    app: {
      version: app.version,
      screen: app.screen,
      engine: app.engine,
      editors: status
        ? {
            photoshop: { found: status.editors.photoshop.found, version: status.editors.photoshop.version ?? null },
            gimp: { found: status.editors.gimp.found }
          }
        : null,
      plan: {
        shown: app.plan.shown,
        pro_tools_listed: app.plan.pro_tools_listed,
        pro_module: status?.modules.find((m) => m.sku === 'pro')?.version ?? null,
        license: status ? licenseFacts(status.license) : null
      },
      settings: app.settings === 'unreadable' || !app.settings
        ? app.settings
        : { offline: app.settings.offline === true, editor: app.settings.editor, default_editor: app.settings.default_editor ?? 'auto' },
      chat: app.chat,
      ai_apps: status ? status.clients.map((c) => ({ id: c.id, detected: c.detected, registered: c.registered, entry: c.entry })) : null,
      log: app.log.slice(-LOG_LINES),
      errors: app.errors
    },
    engine: engineBundle ?? null
  };
  const clean = scrubDeep(diag) as { app: { log: string[] }; engine: Record<string, unknown> | null };
  // The report's own id field is the only id it carries; Rust sets it from the Usage statistics setting.
  if (clean.engine && typeof clean.engine === 'object') delete clean.engine.install_id;
  // Trim the longest lists first until the whole object fits.
  const lists: Array<() => string[] | undefined> = [
    () => clean.engine?.desktop_log as string[] | undefined,
    () => clean.engine?.server_log as string[] | undefined,
    () => clean.app.log
  ];
  let size = utf8Bytes(JSON.stringify(clean));
  for (const get of lists) {
    const list = get();
    while (size > MAX_DIAGNOSTICS_BYTES && Array.isArray(list) && list.length > 0) {
      list.splice(0, Math.max(1, Math.ceil(list.length / 4)));
      size = utf8Bytes(JSON.stringify(clean));
    }
  }
  if (size > MAX_DIAGNOSTICS_BYTES && clean.engine) {
    clean.engine = { trimmed: 'The engine diagnostics were too large to include.' };
  }
  return clean as Record<string, unknown>;
}

export interface Form {
  kind: Kind;
  description: string;
  email: string;
  includeDiagnostics: boolean;
  includeScreenshot: boolean;
}

/** The draft for Rust: the description and diagnostics scrubbed, the email only when given, the picture only when on. */
export function buildDraft(form: Form, diagnostics: Record<string, unknown> | null, screenshot: Screenshot | null): Draft {
  const draft: Draft = { kind: form.kind, description: scrubText(form.description.trim()) };
  const email = form.email.trim();
  if (email) draft.contact_email = email;
  if (form.includeDiagnostics && diagnostics) draft.diagnostics = diagnostics;
  // Only the two fields Rust accepts: the window keeps a preview URL beside them.
  if (form.includeScreenshot && screenshot) draft.screenshot = { type: screenshot.type, data: screenshot.data };
  return draft;
}

/** Exactly the body the server receives, with the picture shown as its size instead of its bytes. */
export function previewBody(draft: Draft, meta: ReportMeta): Record<string, unknown> {
  const body: Record<string, unknown> = {
    install_id: meta.install_id,
    app_version: meta.app_version,
    os: meta.os,
    arch: meta.arch,
    kind: draft.kind,
    description: draft.description
  };
  if (draft.contact_email) body.contact_email = draft.contact_email;
  if (draft.diagnostics) body.diagnostics = draft.diagnostics;
  if (draft.screenshot) {
    const kb = Math.round((draft.screenshot.data.length * 3) / 4 / 1024);
    body.screenshot = { type: draft.screenshot.type, data: `(the picture shown above, ${kb} KB)` };
  }
  return body;
}

/**
 * Control and text-direction characters, which Rust and the server refuse in an email address. Built from
 * escapes so the source holds no invisible characters.
 */
const HIDDEN = new RegExp(
  '[\\u0000-\\u001F\\u007F-\\u009F\\u200E\\u200F\\u061C\\uFEFF\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]'
);

/** A plain-English check before sending; null when the form is ready. */
export function formProblem(form: Form): string | null {
  if (!form.description.trim()) return 'Say what happened first.';
  // Measured after scrubbing, as sent: a removed key can make the text longer.
  if (scrubText(form.description.trim()).length > MAX_DESCRIPTION) return `Keep it under ${MAX_DESCRIPTION.toLocaleString('en-US')} characters.`;
  const email = form.email.trim();
  if (HIDDEN.test(email)) {
    return 'That email address has hidden characters in it, often from copying it. Type it in again, or leave it empty.';
  }
  if (email && !/^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email)) {
    return 'That email address does not look right. Check it, or leave it empty.';
  }
  return null;
}

export const reportMeta = () => invoke<ReportMeta>('report_meta');
/** A model's name as a report may carry it: a public name, or 'custom' for the person's own. Null when Rust can't be asked. */
export const publicModelName = (kind: KindToken, model: string): Promise<string | null> =>
  invoke<string>('report_model', { kind, model }).catch(() => null);
/** The engine's cleaned-up diagnostic bundle, or null when the engine could not be run. */
export async function engineBundle(): Promise<unknown> {
  try {
    return parseJsonOutput<unknown>(await invoke<CliOutput>('report_json'));
  } catch {
    return null;
  }
}
/** Sends the report. Resolves to its id ("R-7F3K2Q"). */
export const sendReport = (draft: Draft) => invoke<string>('report_send', { draft });
/** Saves the report to the Downloads folder. Resolves to the file's path. */
export const saveReport = (draft: Draft) => invoke<string>('report_save', { draft });

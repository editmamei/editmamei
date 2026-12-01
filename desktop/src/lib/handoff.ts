import { invoke } from '@tauri-apps/api/core';
import { sanitizeBlocks, type ModelBlock } from './panel-host';

export interface HandoffRequest {
  v: number;
  id: string;
  kind: string;
  tool: string;
  panel_uri: string;
  created_at: string;
  expires_at: string;
  tool_result: { content?: unknown[]; structuredContent?: unknown };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The handoff id on this window's URL (`?handoff=<id>`), when it is one. */
export function handoffIdFromSearch(search: string): string | null {
  const id = new URLSearchParams(search).get('handoff');
  return id && UUID.test(id) ? id.toLowerCase() : null;
}

export type ParsedRequest = { ok: true; request: HandoffRequest } | { ok: false; message: string };

/** Checks a request file's text: version, kind, panel and expiry. A sentence for what is wrong. */
export function parseRequest(text: string, id: string, now = Date.now()): ParsedRequest {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { ok: false, message: 'The markup request is not valid.' };
  }
  if (typeof data !== 'object' || data === null) return { ok: false, message: 'The markup request is not valid.' };
  if (data.v !== 1) return { ok: false, message: 'This markup request is from a newer version. Update Editmamei Desktop.' };
  if (data.id !== id) return { ok: false, message: 'The markup request is for a different window.' };
  if (data.kind !== 'markup') return { ok: false, message: 'This kind of request is not supported by this version.' };
  if (typeof data.panel_uri !== 'string' || !data.panel_uri.startsWith('ui://'))
    return { ok: false, message: 'The markup request names no panel.' };
  const expires = Date.parse(String(data.expires_at));
  if (Number.isFinite(expires) && now >= expires)
    return { ok: false, message: 'This markup request expired. Ask for the markup window again.' };
  if (typeof data.tool_result !== 'object' || data.tool_result === null)
    return { ok: false, message: 'The markup request carries no photo.' };
  return { ok: true, request: data as unknown as HandoffRequest };
}

export const handoffRead = (id: string): Promise<string> => invoke<string>('handoff_read', { id });

export function handoffRespond(id: string, status: 'done' | 'cancelled', content: ModelBlock[] = []): Promise<void> {
  return invoke('handoff_respond', { id, status, content: sanitizeBlocks(content) });
}

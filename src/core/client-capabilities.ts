/**
 * What the client making the current tool call announced about itself.
 *
 * A 2025 client states its capabilities once, in `initialize`; a 2026-07-28 client states them in
 * every request's `_meta`. The server binds whichever applies to the call it is handling, so a
 * handler (or a module through `HostApi.clientCapabilities`) sees the capabilities of the client
 * that made THIS call and never another connection's.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { ClientCapabilities } from '@modelcontextprotocol/server';
import { MCP_APPS_EXTENSION } from './panels.js';

interface CallClientState {
  caps: ClientCapabilities | undefined;
}

// Process-global, like the other call-scoped stores: a downloaded module bundles its own copy of
// this file, and both copies must read the one store the server wrote.
const STORE_KEY = Symbol.for('editmamei.clientCapabilitiesStore.v1');
const processGlobals = globalThis as unknown as Record<
  symbol,
  AsyncLocalStorage<CallClientState> | undefined
>;
const storage = (processGlobals[STORE_KEY] ??= new AsyncLocalStorage<CallClientState>());

/** Run `fn` with `caps` as the capabilities of the client making the call. */
export function runWithClientCapabilities<T>(caps: ClientCapabilities | undefined, fn: () => T): T {
  return storage.run({ caps }, fn);
}

/** The capabilities the calling client announced; undefined outside a call or when none were seen. */
export function currentClientCapabilities(): ClientCapabilities | undefined {
  return storage.getStore()?.caps;
}

/**
 * Whether a client renders MCP Apps panels: true when it declared the `io.modelcontextprotocol/ui`
 * extension, false when it announced its capabilities without it, undefined when no capabilities
 * were seen (so nothing can be said either way).
 */
export function clientTakesPanels(caps: ClientCapabilities | undefined): boolean | undefined {
  if (caps === undefined || caps === null) return undefined;
  const extensions = (caps as { extensions?: Record<string, unknown> | null }).extensions;
  return extensions != null && extensions[MCP_APPS_EXTENSION] != null;
}

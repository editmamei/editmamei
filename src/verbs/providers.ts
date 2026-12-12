/**
 * Op providers (kernel ABI 3): how a module (Pro, a host such as Connect) supplies ops for verbs
 * the engine defines, instead of registering tools of its own (plan section 10).
 *
 * The engine owns every verb, its name and its family. A provider adds the code behind some ops:
 *   - for a verb the catalog already defines (core or generated), ops for one editor, merged into
 *     that editor's bindings beside the engine's own; an op the verb doesn't declare is refused;
 *   - for a host-only verb (catalog HOST_ONLY), the whole verb: its ops and, until the catalog
 *     holds that verb's schema, its input schema. Ops without an editor run on the host, with no
 *     document routing.
 *
 * Registration is checked here, in one place, so a module can't add a verb the engine doesn't
 * know, rename one, or move it to another family.
 */
import type { ObjectSchema, ToolResult } from '../core/tool-registry.js';
import { ALL_VERB_NAMES, HOST_ONLY } from './catalog.js';
import type { BindContext, EditorId } from './types.js';

/** The code behind one op. */
export interface OpImpl {
  run(args: Record<string, unknown>, ctx: BindContext): Promise<ToolResult>;
  /** Registered tools the op needs; it is offered only while all of them are registered. */
  needs?: string[];
  /** How long the op may take, when longer than the default tool budget. */
  budgetMs?: number;
}

export interface OpProvider {
  verb: string;
  /** The editor these ops run in. Absent: host ops, run without an editor (host-only verbs). */
  editor?: EditorId;
  /** Op name to its code. A verb with no op field uses the single op 'default'. */
  ops: Record<string, OpImpl>;
  /**
   * Host-only verbs only: the verb's input schema, while the catalog doesn't hold it yet. Ignored
   * for a verb the catalog already defines.
   */
  input?: ObjectSchema;
  /** Host-only verbs only: the op field, when the verb has several ops. */
  opField?: string;
  /** Host-only verbs only: one line for tools/list. */
  description?: string;
  /** Host-only verbs only: the tool's `_meta`, such as the MCP Apps panel its result shows in. */
  meta?: Record<string, unknown>;
  readOnly?: boolean;
  /** Host-only verbs only: false for a verb that only adds (VerbSpec.destructive). */
  destructive?: boolean;
  /** Host-only verbs only: a call may reach outside the service (VerbSpec.openWorld). */
  openWorld?: boolean;
}

/** A provider as accepted, with the module that registered it. */
export interface RegisteredProvider extends OpProvider {
  moduleId: string;
}

const HOST_ONLY_NAMES = new Set(HOST_ONLY.map((h) => h.name));
const KNOWN = new Set(ALL_VERB_NAMES);

export class OpProviderError extends Error {}

/** Every provider modules registered, and who to tell when one arrives. */
export class OpRegistry {
  private readonly providers: RegisteredProvider[] = [];
  private readonly listeners: ((p: RegisteredProvider) => void)[] = [];

  /** Accept a module's providers, or throw naming the first one refused (none are kept then). */
  register(moduleId: string, providers: readonly OpProvider[]): void {
    const accepted = providers.map((p) => this.check(moduleId, p));
    for (const p of accepted) {
      this.providers.push(p);
      for (const l of this.listeners) l(p);
    }
  }

  /** Providers registered so far, in order. */
  all(): readonly RegisteredProvider[] {
    return this.providers;
  }

  /** Called for every provider registered from now on (earlier ones: read `all()`). */
  onRegister(listener: (p: RegisteredProvider) => void): void {
    this.listeners.push(listener);
  }

  /** Drop every provider of a module (a downloaded module rolled back). */
  removeModule(moduleId: string): void {
    for (let i = this.providers.length - 1; i >= 0; i--) {
      if (this.providers[i].moduleId === moduleId) this.providers.splice(i, 1);
    }
  }

  private check(moduleId: string, p: OpProvider): RegisteredProvider {
    const where = `module '${moduleId}', verb '${String(p.verb)}'`;
    if (typeof p.verb !== 'string' || !KNOWN.has(p.verb)) {
      throw new OpProviderError(`${where}: the engine defines no such verb.`);
    }
    // A built-in editor, or a host's own (the module ignores one no adapter of its instance has).
    if (
      p.editor !== undefined &&
      (typeof p.editor !== 'string' || !/^[a-z][a-z0-9_]*$/.test(p.editor))
    ) {
      throw new OpProviderError(`${where}: unknown editor '${String(p.editor)}'.`);
    }
    const names = Object.keys(p.ops ?? {});
    if (!names.length) throw new OpProviderError(`${where}: no ops.`);
    for (const n of names) {
      if (typeof p.ops[n]?.run !== 'function') {
        throw new OpProviderError(`${where}: op '${n}' has no run().`);
      }
    }
    const hostOnly = HOST_ONLY_NAMES.has(p.verb);
    if (!hostOnly && p.editor === undefined) {
      throw new OpProviderError(`${where}: ops for an engine verb name the editor they run in.`);
    }
    if (hostOnly && !p.input && !this.providers.some((q) => q.verb === p.verb && q.input)) {
      throw new OpProviderError(`${where}: a host-only verb's first provider gives its input.`);
    }
    if (!hostOnly && (p.input || p.opField || p.description || p.meta)) {
      throw new OpProviderError(
        `${where}: the engine owns this verb's schema; a provider supplies ops only.`
      );
    }
    return { ...p, moduleId };
  }
}

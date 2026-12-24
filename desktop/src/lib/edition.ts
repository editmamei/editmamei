// Free or Pro, derived from the engine. Pure, so it is unit tested; the store that feeds it is edition.svelte.ts.
import type { LicenseReport } from './cli';
import { proToolsListed } from './tool-names';

export type Edition = 'free' | 'pro';

export function proToolsPresent(toolNames: readonly string[]): boolean {
  return proToolsListed((t) => toolNames.includes(t));
}

/**
 * Pro when the engine has the Pro tools and the license does not say otherwise. A license that exists but is not
 * entitled (expired, revoked, removed) means Free even if the module is still loaded until the next restart.
 * No license at all with the tools present is a build with Pro compiled in (a development build), which is Pro.
 * A license report that could not be read does not take Pro away from an engine that has the tools.
 */
export function deriveEdition(toolNames: readonly string[], license: Pick<LicenseReport, 'activated' | 'entitled'> | null): Edition {
  if (!proToolsPresent(toolNames)) return 'free';
  if (license && license.activated && !license.entitled) return 'free';
  return 'pro';
}

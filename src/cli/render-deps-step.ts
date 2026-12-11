/**
 * The render helper's system check for the CLI: `activate` and `repair` install what the engine
 * can and print the rest; `status` only reports.
 */
import { readOffline } from '../core/settings.js';
import {
  checkRenderDeps,
  ensureRenderDeps,
  type RenderDepsProblem,
} from '../platform/render-deps.js';
import { resolveRenderHelper } from '../platform/render-helper.js';

/**
 * Runs the check (installing when `install`) and returns what is still missing, or undefined
 * when this build has no render helper.
 */
export type RenderDepsRunner = (
  install: boolean,
  onInstalling: (what: string) => void
) => Promise<RenderDepsProblem[] | undefined>;

export const defaultRenderDepsRunner: RenderDepsRunner = async (install, onInstalling) => {
  const helper = resolveRenderHelper();
  if (!helper) return undefined;
  if (!install) return (await checkRenderDeps(helper)).problems;
  return ensureRenderDeps(helper, { online: !readOffline(), onInstalling });
};

const indent = (text: string): string =>
  text
    .split('\n')
    .map((l) => `    ${l}`)
    .join('\n');

/** Prints each problem with its fix. */
export function printRenderDepsProblems(
  problems: RenderDepsProblem[],
  write: (s: string) => void,
  prefix = 'Warning: '
): void {
  for (const p of problems) write(`  ${prefix}${p.what}\n  Fix:\n${indent(p.fix)}\n`);
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Installs what the engine can and prints the rest as warnings. Never throws. */
export async function renderDepsStep(
  out: (s: string) => void,
  err: (s: string) => void,
  run: RenderDepsRunner = defaultRenderDepsRunner
): Promise<void> {
  try {
    const problems = await run(true, (what) =>
      out(`  Installing ${what} for the render helper…\n`)
    );
    if (problems) printRenderDepsProblems(problems, err);
  } catch (e) {
    err(`  Warning: could not check the render helper's system needs: ${message(e)}\n`);
  }
}

/** The status lines for the render helper. Checks only; never installs. */
export async function renderDepsStatus(
  out: (s: string) => void,
  run: RenderDepsRunner = defaultRenderDepsRunner
): Promise<void> {
  out('\nRender helper (used to make graphics, video and sound)\n');
  try {
    const problems = await run(false, () => {});
    if (problems === undefined) {
      out('  Status: not included in this build\n');
    } else if (problems.length === 0) {
      out('  Status: ready\n');
    } else {
      out('  Status: missing what it needs; `editmamei repair` installs what it can\n');
      printRenderDepsProblems(problems, out, '');
    }
  } catch (e) {
    out(`  Status: could not check (${message(e)})\n`);
  }
}

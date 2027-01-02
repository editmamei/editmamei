/**
 * The engine's Photoshop scripts as they stand in its source: the Go fragments, and the scripts
 * that TypeScript builds. For the guards that read every script.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

export interface ScriptSource {
  /** Where it is: `file:line`, or `file key` for a Go fragment. */
  at: string;
  text: string;
}

/** Each text of the Go fragments: `vault.Key: \`…\``, `fragments[vault.Key] = \`…\`` or a const. */
function goFragments(): ScriptSource[] {
  const dir = join(ROOT, 'go-core/cmd/buildtemplates');
  return readdirSync(dir)
    .filter((f) => /^fragments.*\.go$/.test(f))
    .flatMap((file) =>
      [
        ...readFileSync(join(dir, file), 'utf8').matchAll(
          /(?:vault\.|const )(\w+)\]?\s*[:=]\s*(?:\w+ \+ )?`([^`]*)`/g
        ),
      ].map((m) => ({ at: `${file} ${m[1]}`, text: m[2] }))
    );
}

/** Each string or template in `src` that holds a catch block; `${…}` in it reads as 0. */
function typeScriptScripts(): ScriptSource[] {
  const src = join(ROOT, 'src');
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .flatMap((file) => {
      const text = readFileSync(join(src, file), 'utf8');
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const found: ScriptSource[] = [];
      const visit = (node: ts.Node): void => {
        const script = ts.isStringLiteralLike(node)
          ? node.text
          : ts.isTemplateExpression(node)
            ? node.head.text + node.templateSpans.map((s) => `0${s.literal.text}`).join('')
            : '';
        if (/catch ?\(/.test(script)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          const where = relative(ROOT, join(src, file)).replace(/\\/g, '/');
          found.push({ at: `${where}:${line}`, text: script });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    });
}

export const scriptSources = (): ScriptSource[] => [...goFragments(), ...typeScriptScripts()];

/** Where the bracket at `open` closes, strings left out; the end of the text when it doesn't. */
function closing(text: string, open: number): number {
  const [a, b] = text[open] === '{' ? ['{', '}'] : ['(', ')'];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) return text.length;
    } else if (c === a) depth++;
    else if (c === b && --depth === 0) return i;
  }
  return text.length;
}

export interface CatchBlock {
  /** The caught error's name. */
  name: string;
  body: string;
}

export function catchBlocks(text: string): CatchBlock[] {
  return [...text.matchAll(/catch ?\((\w+)\) ?\{/g)].map((m) => {
    const open = m.index + m[0].length - 1;
    return { name: m[1], body: text.slice(open + 1, closing(text, open)) };
  });
}

/** Whether a catch block puts the words of its error in a new one and leaves its number behind. */
export function dropsNumber({ name, body }: CatchBlock): boolean {
  // The error by its own name, or its words under another (`var msg = String(e.message || e)`).
  const words = [
    name,
    ...[...body.matchAll(/var (\w+) ?= ?([^;]*);/g)]
      .filter((m) => !/new Error/.test(m[2]) && new RegExp(`\\b${name}\\b`).test(m[2]))
      .map((m) => m[1]),
  ];
  const said = new RegExp(`\\b(?:${words.join('|')})\\b`);
  const restated = [...body.matchAll(/new Error\(/g)].some((m) => {
    const open = m.index + m[0].length - 1;
    const args = body.slice(open + 1, closing(body, open));
    return said.test(args.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''"));
  });
  return restated && !new RegExp(`\\.number ?= ?${name}\\.number`).test(body);
}

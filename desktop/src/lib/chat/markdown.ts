// A small markdown reader that produces a tree of plain text, never HTML. The chat renders the tree with
// Svelte text bindings, which escape everything, so a model reply (or a tool result) cannot inject markup.
// Links and images are not interpreted: their source text is shown as it is. A file path on this computer is the
// one exception: it becomes a `path` piece, which the chat shows as a button that asks the app to open the file.

export type Inline =
  | { kind: 'text' | 'bold' | 'italic' | 'code'; text: string }
  /** A file path in the reply. `path` is the path itself; `code` when it was written as code. */
  | { kind: 'path'; text: string; path: string; code?: boolean };

const MAX_PATH = 1024;
/** A path in running text: a file:// URL, a Windows drive path, or a Unix path with at least two parts. No spaces. */
const PATH_IN_TEXT = /file:\/\/\/?[^\s"'<>`]+|(?<![\w/\\])[A-Za-z]:[\\/][^\s"'<>|?*`]+|(?<![\w.:/\\~-])\/(?:[^\s/"'<>|?*`]+\/)+[^\s/"'<>|?*`]+/g;
/** Punctuation that ends a sentence, not the path. */
const TRAILING = /[.,;:!?)\]}'"]+$/;

/**
 * The path a piece of text names, or null. A file:// URL is turned into its path. Network paths (\\server or
 * //server) and anything with control characters are not paths here, so they never become a button.
 */
export function pathOf(raw: string): string | null {
  let p = raw.trim();
  if (/^file:/i.test(p)) {
    p = p.replace(/^file:\/\//i, '');
    try {
      p = decodeURIComponent(p);
    } catch {
      return null;
    }
    // file:///C:/x names C:/x; file:///Users/x names /Users/x.
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
    else if (!p.startsWith('/')) return null;
  }
  if (!p || p.length > MAX_PATH) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) return null;
  if (/^[\\/]{2}/.test(p)) return null;
  if (/^[A-Za-z]:[\\/]./.test(p)) return p;
  if (/^\/[^/\s][^/]*\/./.test(p)) return p;
  return null;
}

/** Plain text, with every file path in it split out as a `path` piece. */
export function splitPaths(src: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  PATH_IN_TEXT.lastIndex = 0;
  for (let m = PATH_IN_TEXT.exec(src); m; m = PATH_IN_TEXT.exec(src)) {
    const tail = TRAILING.exec(m[0])?.[0] ?? '';
    const raw = m[0].slice(0, m[0].length - tail.length);
    const path = pathOf(raw);
    if (!path) continue;
    if (m.index > last) out.push({ kind: 'text', text: src.slice(last, m.index) });
    out.push({ kind: 'path', text: raw, path });
    last = m.index + raw.length;
  }
  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) });
  return out;
}

export type Block =
  | { kind: 'paragraph'; inline: Inline[] }
  | { kind: 'heading'; inline: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'code'; text: string };

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^*\n]+)\*(?![\w*])/g;
  let last = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m.index > last) out.push(...splitPaths(src.slice(last, m.index)));
    if (m[1] !== undefined) {
      // Code that is a whole path (spaces allowed, since the backticks mark where it ends) is a path too.
      const path = pathOf(m[1]);
      out.push(path ? { kind: 'path', text: m[1], path, code: true } : { kind: 'code', text: m[1] });
    } else if (m[2] !== undefined) out.push({ kind: 'bold', text: m[2] });
    else out.push({ kind: 'italic', text: m[3] });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(...splitPaths(src.slice(last)));
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'paragraph', inline: parseInline(para.join('\n')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', inline: parseInline(heading[1]) });
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(parseInline(item[3]));
      else blocks.push({ kind: 'list', ordered, items: [parseInline(item[3])] });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

/** A panel's message split for display: its first line, and the rest (written for the model) for a Details toggle. */
export function panelSummary(text: string): { first: string; rest: string } {
  const lines = text.trim().split(/\r?\n/);
  return { first: lines[0] ?? '', rest: lines.slice(1).join('\n').trim() };
}

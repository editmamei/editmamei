/**
 * One round of everyday work in one language, through the verbs, in a real editor: every value is
 * written, then read back from the editor with a separate call. The live suites run it once per
 * sample in LANGUAGES (tests/photocraft-live, tests/gimp-live).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PLAIN } from './languages.ts';

/** Calls a verb and gives back its structured result; throws when the call fails. */
export type VerbCall = (
  verb: string,
  args: Record<string, unknown>
) => Promise<Record<string, unknown>>;

/** What a round read back. A sample arrived whole when it equals `expectedRound(value)`. */
export interface Round {
  /** The words of a text layer made with the sample. */
  text: unknown;
  /** The words of a plain text layer that was then given the sample. */
  textSet: unknown;
  /** Whether the layer list has the new name of a renamed layer. */
  renamed: boolean;
  /** Whether the saved selection is listed, and loads. */
  selectionListed: boolean;
  selectionLoaded: boolean;
  /** Whether the renamed layer is gone once deleted by its name. */
  deleted: boolean;
  /** Whether the checkpoint made before that brings it back, and the words with it. */
  restored: boolean;
  textRestored: unknown;
  /** Whether the export is on disk under its name, and opens again. */
  exported: boolean;
  reopened: boolean;
}

export const expectedRound = (value: string): Round => ({
  text: value,
  textSet: value,
  renamed: true,
  selectionListed: true,
  selectionLoaded: true,
  deleted: true,
  restored: true,
  textRestored: value,
  exported: true,
  reopened: true,
});

/** Every string in a result, however deep: the editors shape their lists differently. */
function stringsIn(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (v === null || typeof v !== 'object') return [];
  return Object.values(v).flatMap(stringsIn);
}

/** The words of one text layer, read from the editor. */
async function wordsOf(call: VerbCall, document: string, layer: string): Promise<unknown> {
  const { text } = await call('inspect', { document, what: 'layer', layer });
  return text !== null && typeof text === 'object' ? (text as { text?: unknown }).text : text;
}

/** Run the round on a canvas of its own, exporting into `folder`. */
export async function languageRound(
  call: VerbCall,
  editor: string,
  value: string,
  folder: string
): Promise<Round> {
  const made = await call('new_canvas', { width: 900, height: 200, fill: '#ffffff', editor });
  let document = String(made.document);
  try {
    const layers = async () => stringsIn(await call('inspect', { document, what: 'layers' }));
    const name = `${value} 2`;

    // Taken away again before the next text layer: Photoshop names a text layer after its words,
    // and two layers of one name can't be told apart.
    const plain = await call('text', { document, op: 'create', text: PLAIN, at: [20, 100] });
    const set = await call('text', { document, op: 'set', layer: plain.layer, text: value });
    const setLayer = String(set.layer ?? plain.layer);
    const textSet = await wordsOf(call, document, setLayer);
    await call('layer', { document, op: 'delete', layer: setLayer });

    const words = await call('text', { document, op: 'create', text: value, at: [20, 20] });
    const textLayer = String(words.layer);
    const text = await wordsOf(call, document, textLayer);

    await call('layer', { document, op: 'create', name: 'Plain' });
    await call('layer', { document, op: 'set', layer: 'Plain', name });
    const renamed = (await layers()).includes(name);

    const region = { x: 10, y: 10, width: 50, height: 50 };
    await call('select', { document, mode: 'rectangle', region });
    await call('saved_selection', { document, op: 'save', name: value });
    const selectionListed = stringsIn(
      await call('saved_selection', { document, op: 'list' })
    ).includes(value);
    await call('select', { document, mode: 'none' });
    await call('saved_selection', { document, op: 'load', name: value });
    const selection = await call('inspect', { document, what: 'selection' });
    // Photoshop's answer is one level down.
    const info = (selection.selection_info ?? selection) as { has_selection?: unknown };
    const selectionLoaded = info.has_selection === true;
    await call('select', { document, mode: 'none' });

    const checkpoint = await call('history', { document, op: 'checkpoint' });
    await call('layer', { document, op: 'delete', layer: name });
    const deleted = !(await layers()).includes(name);
    const back = await call('history', {
      document,
      op: 'restore',
      checkpoint_id: checkpoint.checkpoint_id,
    });
    // GIMP restores into a new document.
    document = String(back.document ?? document);
    const restored = (await layers()).includes(name);
    const textRestored = await wordsOf(call, document, textLayer);

    const file = join(folder, `${value}.png`);
    await call('export_photo', { document, file_path: file, overwrite: true });
    const exported = existsSync(file);
    const again = await call('open_photo', { file_path: file, editor });
    await call('close_photo', { document: again.document });

    return {
      text,
      textSet,
      renamed,
      selectionListed,
      selectionLoaded,
      deleted,
      restored,
      textRestored,
      exported,
      reopened: String(again.document) !== document,
    };
  } finally {
    await call('close_photo', { document });
  }
}

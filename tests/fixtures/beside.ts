/**
 * What the engine gives a binding that needs a second photo or another verb (`beside`), for the
 * tests that run a binding on its own. Another photo is open, whatever is looked for in it is
 * found, and every call the binding makes still goes through the test's own context.
 */
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError, type BindContext, type DocRef } from '@editmamei/verbs/types.ts';

/** The document a file opens as, and the one a copy makes. */
const OTHER = '9';
const SIZE = { width: 400, height: 300 };
const FOUND = { x: 100, y: 60, width: 80, height: 120 };

export function withBeside(ctx: BindContext, calls: unknown[] = []): BindContext {
  const answers = (doc: DocRef | undefined): BindContext => ({
    ...ctx,
    doc,
    invoke: async (tool, args) => {
      const r = await ctx.invoke(tool, args);
      if (tool !== 'gimp_cut_out' || r.isError) return r;
      const said = {
        copy: { image: Number(OTHER) },
        measure: { ...SIZE, box: Object.values(FOUND) },
        place: { layer: args.name },
      }[String(args.op)];
      return { ...r, structuredContent: said };
    },
    ...(ctx.executeScript
      ? {
          executeScript: async (body: string, ...rest: never[]) => {
            const r = await ctx.executeScript!(body, ...rest);
            if (body.includes('Editmamei cut-out')) return { id: Number(OTHER) };
            if (body.includes('selection.bounds') && body.includes('o.box')) {
              return { ...SIZE, box: FOUND };
            }
            return body.includes('boundsNoMask') ? { layer: 'Cut out' } : r;
          },
        }
      : {}),
  });
  const mine = answers(ctx.doc);
  mine.beside = {
    at: async (doc) => ({ ...answers(doc), beside: mine.beside }),
    run: async (verb, op, args, doc): Promise<ToolResult> => {
      calls.push({ verb, op, args, doc: doc?.id });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: verb === 'open_photo' ? { document: OTHER } : {},
      };
    },
    open: async () => [ctx.doc?.id ?? '1'],
    parse: (id) => {
      if (typeof id !== 'string') throw new VerbError('Not a document.', 'bad_input');
      return { editor: ctx.doc!.editor, id: id.replace(/^\w+:/, '') };
    },
  };
  return mine;
}

/** The same over PhotoCraft's stand-in, whose own bindings open the photo and select in it. */
export function withPhotoCraftBeside(ctx: BindContext): BindContext {
  const mine: BindContext = { ...ctx };
  const run = (verb: string, op: string, args: Record<string, unknown>, doc?: DocRef) =>
    photocraftAdapter.bindings[verb]![op]!.run(args, { ...mine, doc });
  mine.beside = {
    at: async (doc) => ({ ...mine, doc }),
    run: (verb, op, args, doc) =>
      verb === 'select'
        ? run('select', 'rectangle', { region: { x: 10, y: 10, width: 30, height: 40 } }, doc)
        : run(verb, op, args, doc),
    open: async () => (await photocraftAdapter.listDocuments(mine)).map((d) => d.id),
    parse: (id) => ({ editor: 'photocraft', id: String(id).replace(/^\w+:/, '') }),
  };
  return mine;
}

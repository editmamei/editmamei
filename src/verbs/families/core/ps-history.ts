/**
 * Photoshop's history, counted in verb calls (v2 design, rule 5). One verb call can make several
 * history states (a curves layer, then its mask), so stepping back one state undid half a call.
 *
 * Around every changing call the engine reads the document's history (the states, not the
 * snapshots) and records how many states the call added. Photoshop drops its oldest states once
 * the history is full, so the count is found by matching names, not by comparing positions.
 * `history op=undo steps=n` then steps back the states of the last n calls.
 *
 * When the history changed between two calls (the person edited by hand, or an escape hatch ran),
 * the record for that document is dropped: undoing then would take back someone else's work.
 */
import { apart, holdTo } from '../../../core/steady-document.js';
import { VerbError, type BindContext, type DocRef, type HistoryTracker } from '../../types.js';
import { script } from '../../adapters/photoshop-lib.js';

/** The document's history states (snapshots left out) and which one is current. */
export interface HistoryRead {
  names: string[];
  /** Index of the current state in `names`; -1 when a snapshot is current. */
  index: number;
  /** The id of the undone state after the current one: another call can leave the same names. */
  next?: number;
}

interface DocHistory {
  /** States each undoable call added, oldest first. */
  undo: number[];
  /** States each undone call had added, next to redo last. */
  redo: number[];
  /** The history as the last tracked call left it. */
  last?: HistoryRead;
}

const docs = new Map<string, DocHistory>();

const key = (doc: DocRef) => `${doc.editor}:${doc.id}`;

// An action reference counts states from 1, snapshots included, so the one after `at` is at+2.
export const READ_HISTORY = `var d=app.activeDocument;var hs=d.historyStates;var cur=d.activeHistoryState;
var names=[];var idx=-1;var at=0;
for(var i=0;i<hs.length;i++){if(hs[i].snapshot)continue;if(hs[i]===cur){idx=names.length;at=i;}names.push(String(hs[i].name));}
var next=null;
if(idx>=0&&idx+1<names.length)try{var hr=new ActionReference();hr.putIndex(stringIDToTypeID('historyState'),at+2);
next=executeActionGet(hr).getInteger(stringIDToTypeID('ID'));}catch(e){}
return {names:names,index:idx,next:next};`;

export async function readHistory(ctx: BindContext): Promise<HistoryRead | undefined> {
  try {
    return asHistory(await script(ctx, READ_HISTORY));
  } catch {
    return undefined;
  }
}

function asHistory(v: unknown): HistoryRead | undefined {
  const r = v as Partial<HistoryRead> | undefined;
  if (!r || !Array.isArray(r.names) || typeof r.index !== 'number') return undefined;
  return {
    names: r.names.map(String),
    index: r.index,
    ...(typeof r.next === 'number' ? { next: r.next } : {}),
  };
}

/**
 * Make the document with this id the active one, and with `history`, read its history too, in one
 * script: each script is a round trip to Photoshop, and every changing call did both. A document
 * that isn't open: `{missing: true}`. A history that can't be read: `history` left out.
 */
export function focusScript(id: number, history: boolean): string {
  return `var __fid=${JSON.stringify(id)};var __fd=null;
for(var __fi=0;__fi<app.documents.length;__fi++){if(app.documents[__fi].id===__fid){__fd=app.documents[__fi];break;}}
if(!__fd)return {missing:true};
if(app.activeDocument.id!==__fid)app.activeDocument=__fd;
${history ? `try{return {history:(function(){${READ_HISTORY}})()};}catch(__fe){}` : ''}
return {};`;
}

/**
 * Focus `doc` (and read its history): the document missing is the only error. What the call runs from here on stays on
 * this document, also when a person or another program makes another one active in between.
 */
export async function focusDocument(
  doc: DocRef,
  ctx: BindContext,
  history: boolean
): Promise<HistoryRead | undefined> {
  // A host without direct scripting: the document tool's activate, and no history.
  const r = await apart(async () =>
    ctx.executeScript
      ? ((await script(ctx, focusScript(Number(doc.id), history))) as
          { missing?: boolean; history?: unknown } | undefined)
      : {
          missing: (await ctx.invoke('ps_document', { op: 'activate', id: Number(doc.id) }))
            .isError,
        }
  );
  if (r?.missing) {
    throw new VerbError(
      `Photoshop document ${doc.id} isn't open. inspect what=documents lists what is.`,
      'no_document',
      { document: `ps:${doc.id}` }
    );
  }
  holdTo(Number(doc.id));
  return asHistory(r?.history);
}

/**
 * How many states the call added, from the history before and after it. The states up to the old
 * current one survive the call, shifted left by however many Photoshop dropped from the start.
 * Undefined when that can't be told (a snapshot was current, or every old state was dropped).
 */
export function statesAdded(before: HistoryRead, after: HistoryRead): number | undefined {
  if (before.index < 0 || after.index < 0) return undefined;
  const kept = before.names.slice(0, before.index + 1);
  for (let shift = 0; shift < kept.length; shift++) {
    const tail = kept.slice(shift);
    if (tail.length > after.names.length) continue;
    if (tail.every((n, i) => after.names[i] === n)) {
      const added = after.index - (tail.length - 1);
      return added >= 0 ? added : undefined;
    }
  }
  return undefined;
}

export function sameHistory(a: HistoryRead | undefined, b: HistoryRead | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.index === b.index &&
    a.next === b.next &&
    a.names.length === b.names.length &&
    a.names.every((n, i) => b.names[i] === n)
  );
}

/** The history before a call; drops the record when it changed since our last call. */
function markBefore(doc: DocRef, now: HistoryRead | undefined): HistoryRead | undefined {
  const h = docs.get(key(doc));
  // Changed since our last call: what is on top isn't ours any more.
  if (h && h.last && !sameHistory(h.last, now)) docs.delete(key(doc));
  return now;
}

export const photoshopHistory: HistoryTracker = {
  look: (ctx) => readHistory(ctx),
  async addedNothing(ctx, since) {
    const now = await readHistory(ctx);
    return !!since && !!now && statesAdded(since as HistoryRead, now) === 0;
  },
  async before(doc, ctx) {
    return markBefore(doc, await readHistory(ctx));
  },
  async focusAndBefore(doc, ctx) {
    return markBefore(doc, await focusDocument(doc, ctx, true));
  },
  async after(doc, ctx, mark, refused = false) {
    const before = mark as HistoryRead | undefined;
    const now = await readHistory(ctx);
    const added = before && now ? statesAdded(before, now) : undefined;
    if (added === undefined) {
      docs.delete(key(doc));
      return;
    }
    const h = docs.get(key(doc)) ?? { undo: [], redo: [] };
    // A call that added no state (refused, or nothing to change) has nothing to undo: recording it
    // would make the next undo take back nothing instead of the call before it.
    if (added > 0 && refused) {
      // Setting the selection aside and putting it back leaves states, but nothing to undo: they go
      // back with the call before, which an undo is meant for.
      if (h.undo.length) h.undo[h.undo.length - 1]! += added;
      h.redo = [];
    } else if (added > 0) {
      h.undo.push(added);
      h.redo = [];
    } else if (!sameHistory(before, now)) {
      // Nothing was added, but the undone states are others now: a call that failed part way and
      // was stepped back. Redo would bring back what that call made.
      h.redo = [];
    }
    h.last = now;
    docs.set(key(doc), h);
  },
  forget(doc) {
    docs.delete(key(doc));
  },
};

/**
 * Run a script that only reads the photo but has to borrow history states for it, stepping back
 * over them itself. They stay behind as undone states, which would read as someone else's work and
 * end the record: the record moves on to them. What could be redone is gone, as Photoshop drops it.
 */
export async function runAside(ctx: BindContext, body: string): Promise<unknown> {
  const read = `(function(){${READ_HISTORY}})()`;
  const r = (await script(
    ctx,
    `var __h0=${read};var __r=(function(){${body}})();return {result:__r,before:__h0,after:${read}};`
  )) as { result?: unknown; before?: unknown; after?: unknown } | undefined;
  const h = ctx.doc && docs.get(key(ctx.doc));
  const after = asHistory(r?.after);
  if (h?.last && after && sameHistory(h.last, asHistory(r?.before))) {
    // With very few history states kept, the script can't step back and tidies up with more states
    // instead. An undo would then bring back what it took out, so the record ends here.
    const steppedBack = after.index < 0 ? h.last.index < 0 : statesAdded(h.last, after) === 0;
    if (steppedBack) {
      docs.set(key(ctx.doc!), {
        undo: h.undo,
        redo: sameHistory(h.last, after) ? h.redo : [],
        last: after,
      });
    } else {
      docs.delete(key(ctx.doc!));
    }
  }
  return r?.result;
}

/** The verb calls that can be undone and redone in `doc`, as the tracker knows them. */
export function trackedHistory(doc: DocRef): DocHistory | undefined {
  return docs.get(key(doc));
}

/** Store the history after an undo or redo moved it. */
export function setTrackedHistory(doc: DocRef, h: DocHistory): void {
  docs.set(key(doc), h);
}

export function forgetTrackedHistory(doc: DocRef): void {
  docs.delete(key(doc));
}

/** For tests. */
export function resetPhotoshopHistory(): void {
  docs.clear();
}

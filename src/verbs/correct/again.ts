/** An edit added and taken back over and over, with nearly the same values each time. */
import type { VerbSpec } from '../types.js';

/** What sets an edit up, or only looks: it stands between two tries of the same edit without ending them. */
const BETWEEN = new Set(['select', 'modify_selection', 'saved_selection']);

/** Photos and edits kept: the oldest go first. */
const MOST = 100;

interface Photo {
  edits: string[];
  back?: { edit: string; times: number };
}

export class TakenBack {
  private readonly photos = new Map<string, Photo>();

  /** Counts a call that changed a photo. For an undo: what to say once the same edit was taken back twice in a row. */
  after(document: string, verb: VerbSpec, op: string, args: Record<string, unknown>): string {
    if (verb.name === 'history' && op !== 'undo') {
      // Another state of the photo: what was made and taken back before it no longer counts.
      if (op === 'redo' || op === 'restore') this.photos.delete(document);
      return '';
    }
    const p = this.photos.get(document) ?? { edits: [] };
    this.photos.delete(document);
    this.photos.set(document, p);
    if (this.photos.size > MOST) this.photos.delete(this.photos.keys().next().value as string);
    if (verb.name !== 'history') {
      const edit = verb.opField ? `${verb.name} ${verb.opField}=${op}` : verb.name;
      p.edits.push(edit);
      if (p.edits.length > MOST) p.edits.shift();
      if (p.back && p.back.edit !== edit && !BETWEEN.has(verb.name)) delete p.back;
      return '';
    }
    const steps = Math.max(1, Number(args.steps) || 1);
    const edit = p.edits
      .splice(-steps)
      .reverse()
      .find((e) => !BETWEEN.has(e.split(' ')[0]!));
    if (!edit) return '';
    p.back = { edit, times: p.back?.edit === edit ? p.back.times + 1 : 1 };
    if (p.back.times < 2) return '';
    return (
      `That is ${p.back.times} times in a row that ${edit} was made and taken back. Values close to those give nearly ` +
      'the same picture: use clearly different ones, or leave this edit out and go on.'
    );
  }

  /** What is known of a photo now, to go back to when the undo counted next is itself undone. */
  kept(document: string): () => void {
    const p = this.photos.get(document);
    const was = p && { edits: [...p.edits], ...(p.back ? { back: { ...p.back } } : {}) };
    return () => {
      if (was) this.photos.set(document, was);
      else this.photos.delete(document);
    };
  }

  forget(document: string): void {
    this.photos.delete(document);
  }

  /** Forgets the photos `gone` says are another photo now, or none. */
  forgetWhere(gone: (document: string) => boolean): void {
    for (const k of [...this.photos.keys()]) if (gone(k)) this.photos.delete(k);
  }
}

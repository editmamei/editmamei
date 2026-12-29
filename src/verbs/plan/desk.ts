/**
 * The Director and the Critic at work: keeps the checklist of every edit, follows the calls that
 * make it, and checks it in a review and at every save. An edit without a list is asked for one
 * once, and is checked for damage all the same. Nothing here stops a call or changes a photo.
 */
import type { ToolResult } from '../../core/tool-registry.js';
import { roomAround } from '../correct/looks.js';
import type { Box, DocReader } from '../correct/read.js';
import type { Args } from '../correct/work.js';
import type { Moves } from '../correct/tone.js';
import { VerbError, type DocRef } from '../types.js';
import { cellsIn, type Cells } from './cells.js';
import type { Point } from './checklist.js';
import {
  besideFirst,
  judge,
  pageFaults,
  placeNow,
  textLayers,
  told,
  whitenessOf,
  type Judged,
} from './critic.js';
import { lookOf, PlanKeeper, type Size } from './keeper.js';

/** What can be read of a document. `picture`: of all of it, or of a part; none when they are off. */
export interface PlanSight {
  read: DocReader;
  picture(region?: Box): Promise<ToolResult | undefined>;
}

export interface PlanDeps {
  /** The document a call names, or the one in use, and the key it is remembered under. */
  locate(args: Args): Promise<{ doc: DocRef; photo: string } | undefined>;
  /** The conversation a call belongs to; none when it can't be told. */
  key(): string | undefined;
  nameOf(doc: DocRef): string;
  sight(doc: DocRef): Promise<PlanSight | undefined>;
  /** What the edits did to the photo's light parts and blacks, where it still holds. */
  standing(photo: string): string[];
  strict(): boolean;
  /** Whether a list can be handed in here. */
  offered(): boolean;
}

/** Said at the first edit made without a checklist. */
const ASK =
  'This edit has no checklist yet. Send plan_edit op=plan with checklist: one point for each thing the person asked. Saving checks it.';
const NEXT =
  'Make these edits and nothing else. plan_edit op=review checks the list, and so does saving.';

/** Calls after which the document may have another size. */
const RESIZES = new Set(['crop', 'resize', 'canvas_size', 'transform_image', 'history']);
/** The most pictures a review answers with: the photo, and the places to look at. */
const MOST_PICTURES = 3;

type Image = Extract<NonNullable<ToolResult['content']>[number], { type: 'image' }>;
const imagesOf = (r: ToolResult | undefined): Image[] =>
  (r?.content ?? []).filter((c): c is Image => c.type === 'image');

const sizeOf = (s: PlanSight): Promise<Size | undefined> => s.read.size().catch(() => undefined);

/** A repair, as a point to judge by eye. */
const repairToLookAt = (r: Box, size: Size): Judged => ({
  goal: 'The repair leaves no smear, no edge and no repeated texture.',
  result: 'look',
  region: {
    x: Math.round(r.x * size.width),
    y: Math.round(r.y * size.height),
    width: Math.max(1, Math.round(r.width * size.width)),
    height: Math.max(1, Math.round(r.height * size.height)),
  },
});

interface Listed {
  goal: string;
  check: string;
  /** How a thing that should be white or gray looks now. */
  now?: string;
}

/** The answer to a checklist that was kept. */
function kept(points: readonly Listed[], documents: readonly string[]): ToolResult {
  const how = (p: Listed) => (p.check === 'look' ? 'by eye' : p.check.replace('_', ' '));
  const where = documents.length ? `for ${documents.join(', ')}` : 'for the document you make next';
  const text = [
    `Checklist kept ${where}:`,
    ...points.map((p, i) => `${i + 1}. ${p.goal} (${how(p)}${p.now ? `; now ${p.now}` : ''})`),
    NEXT,
  ].join('\n');
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      checklist: points,
      ...(documents.length === 1 ? { document: documents[0] } : {}),
      ...(documents.length > 1 ? { documents } : {}),
      next: NEXT,
    },
  };
}

export class PlanDesk {
  private readonly keeper = new PlanKeeper();

  constructor(private readonly deps: PlanDeps) {}

  forget(photo: string): void {
    this.keeper.forget(photo);
  }

  forgetWhere(test: (photo: string) => boolean): void {
    this.keeper.forgetWhere(test);
  }

  endSession(key: string): void {
    this.keeper.endSession(key);
  }

  /** The photo was looked at: its first look is the start. */
  looked(photo: string, result: ToolResult): void {
    if (this.keeper.get(photo)?.start) return;
    const cells = cellsIn(result);
    if (cells) this.keeper.seen(photo, cells, undefined);
  }

  /** The photo as a call left it. Returns what to say of a cast that edit gave it. */
  seen(photo: string, now: Cells, moves: Moves): string | undefined {
    return this.keeper.seen(photo, now, moves, this.deps.strict());
  }

  /**
   * Keeps the list for the document it is about, for each of `documents`, or for the next one when
   * a new design (`fresh`) has none yet. Answers with the list as it will be checked.
   */
  async write(args: Args, points: readonly Point[], fresh = false): Promise<ToolResult> {
    const named = Array.isArray(args.documents) && args.documents.length ? args.documents : [];
    const at: { doc: DocRef; photo: string }[] = [];
    for (const document of fresh ? [] : named.length ? (named as unknown[]) : [args.document]) {
      const one = await this.deps.locate({ ...args, document });
      if (one) at.push(one);
      else if (document !== undefined) {
        throw new VerbError(
          `No open document is ${JSON.stringify(document)}. inspect what=documents lists them.`,
          'no_document'
        );
      }
    }
    if (!at.length) {
      const key = this.deps.key();
      if (key !== undefined) this.keeper.keepForNext(key, points);
      return kept(points, []);
    }
    let listed: Listed[] = [];
    for (const [i, { doc, photo }] of at.entries()) {
      const known = this.keeper.get(photo);
      const sight = await this.deps.sight(doc);
      const size = sight && (await sizeOf(sight));
      // The first list is about the photo as it was first seen; a later one, about the photo now.
      const look = !known?.start || known.list !== undefined || known.mindset;
      const now = look ? cellsIn(await sight?.picture()) : undefined;
      const list = this.keeper.keep(photo, points, size, now, at[0]!.photo);
      if (i > 0) continue;
      listed = points.map(({ goal, check, ...p }) => {
        const place = check === 'neutral' ? placeNow({ goal, check, ...p }, list) : undefined;
        const found = place && list.base ? whitenessOf(list.base, place).found : undefined;
        return { goal, check, ...(found ? { now: found } : {}) };
      });
    }
    return kept(
      listed,
      at.map(({ doc }) => this.deps.nameOf(doc))
    );
  }

  /** A mindset plans the edit of this document from here on: its critic judges the look. */
  async tookMindset(args: Args): Promise<void> {
    const at = await this.deps.locate(args);
    if (at) this.keeper.tookMindset(at.photo);
  }

  /** The check of a document, with its picture. Undefined when there is nothing to check. */
  async review(args: Args): Promise<ToolResult | undefined> {
    const at = await this.deps.locate(args);
    if (!at || !this.toCheck(at.photo)) return undefined;
    const none: ToolResult = { content: [] };
    const checked = await this.withCheck(none, at.doc, at.photo, undefined, true);
    if (checked === none) return undefined;
    const document = this.deps.nameOf(at.doc);
    return { ...checked, structuredContent: { ...checked.structuredContent, document } };
  }

  /** Whether a photo has a list, or edits that no mindset's critic checks. */
  private toCheck(photo: string): boolean {
    const p = this.keeper.get(photo);
    return p !== undefined && (p.list !== undefined || (p.edits > 0 && !p.mindset));
  }

  /** The result with the check of a photo: short at a save, with pictures in a review. */
  async withCheck(
    result: ToolResult,
    doc: DocRef,
    photo: string,
    written?: Size,
    review = false
  ): Promise<ToolResult> {
    if (!this.toCheck(photo)) return result;
    const sight = await this.deps.sight(doc);
    if (!sight) return result;
    const { list, mindset, edits, wrote, shownAt, repaired } = this.keeper.get(photo)!;
    const strict = this.deps.strict();
    const picture = await sight.picture();
    const now = cellsIn(picture);
    if (now) this.keeper.seen(photo, now, undefined, strict);
    const size = await sizeOf(sight);
    const reads = wrote || list?.points.some((p) => p.check === 'words');
    const texts = reads ? await textLayers(sight.read).catch(() => []) : [];
    const facts = {
      ...(now ? { now } : {}),
      ...(size ? { size } : {}),
      ...(written ? { written } : {}),
      words: texts.flatMap((t) => t.words ?? []),
    };
    const judged = list ? list.points.map((p) => judge(p, list, facts)) : [];
    if (review && size) judged.push(...repaired.map((r) => repairToLookAt(r, size)));
    // What was shown since the last edit need not be asked for again.
    const points = review || shownAt !== edits ? judged : judged.filter((j) => j.result !== 'look');
    const first = list?.first === undefined ? undefined : this.keeper.get(list.first)?.last;
    const problems = [
      // A mindset's own critic judges the light, the color and the page.
      ...(mindset
        ? []
        : [
            ...this.deps.standing(photo),
            ...[this.keeper.cast(photo, strict)].filter((c) => c !== undefined),
            ...pageFaults(texts, size),
          ]),
      ...[first && now && besideFirst(lookOf(now), lookOf(first))].filter((b) => b !== undefined),
    ];
    const said = told({
      points,
      problems,
      unlisted: !list,
      again: (list?.checked ?? 0) > 0,
      saving: !review,
    });
    this.keeper.checkedNow(photo, review);
    if (!said) return result;
    const images = review ? imagesOf(picture) : [];
    for (const { region, result: verdict } of review && size ? points : []) {
      if (verdict !== 'look' || !region || images.length >= MOST_PICTURES) continue;
      const part = roomAround([region], size!);
      if (part) images.push(...imagesOf(await sight.picture(part)));
    }
    return {
      ...result,
      content: [...(result.content ?? []), { type: 'text', text: said }, ...images],
      structuredContent: {
        ...result.structuredContent,
        critic: { checklist: points, problems, said },
      },
    };
  }

  /** The result, asking once for the checklist of an edit that has none. */
  withAsk(result: ToolResult, photo: string | undefined): ToolResult {
    if (photo === undefined || !this.deps.offered() || !this.keeper.asks(photo)) return result;
    // Before the picture, which an answer ends with.
    const content = [...(result.content ?? [])];
    const at = content.findIndex((c) => c.type === 'image');
    content.splice(at < 0 ? content.length : at, 0, { type: 'text', text: ASK });
    return {
      ...result,
      content,
      structuredContent: { ...result.structuredContent, checklist_missing: ASK },
    };
  }

  /** Follows a call that worked: what it changed, and where the parts of the photo are now. */
  async follow(
    verb: string,
    args: Args,
    said: Args,
    doc: DocRef,
    photo: string,
    looks: boolean,
    repaired: readonly Box[]
  ): Promise<void> {
    const waiting = this.keeper.waits(this.deps.key(), photo);
    const left = verb === 'crop' ? ((said.region ?? args.region) as Box | undefined) : undefined;
    this.keeper.did(photo, verb, looks, left, repaired);
    if (waiting) this.keeper.keep(photo, waiting);
    if (!this.keeper.get(photo)?.list || !(waiting || RESIZES.has(verb))) return;
    const sight = await this.deps.sight(doc);
    this.keeper.sized(photo, sight && (await sizeOf(sight)));
  }
}

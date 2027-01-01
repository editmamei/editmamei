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
import { forEmptyPage, MOST_POINTS, placesOfPreview, wishOf, type Point } from './checklist.js';
import {
  besideFirst,
  judge,
  pageFaults,
  placeNow,
  told,
  whitenessOf,
  type Judged,
  type Report,
} from './critic.js';
import { lookOf, PlanKeeper, sameList, sameSize, type Photo, type Size } from './keeper.js';

/** What can be read of a document. `picture`: of all of it, or of a part; none when they are off. */
export interface PlanSight {
  /** Whether the editor could turn to the document. Nothing of it can be read when it could not. */
  reached: boolean;
  read: DocReader;
  picture(region?: Box): Promise<ToolResult | undefined>;
  /** What the last failed read said (it may be nothing). Undefined when the editor says that the document is not open. */
  unread(): Promise<string | undefined>;
  /** Whether a save can write a copy smaller than the document. */
  smallerCopies: boolean;
}

/** An open document and the key it is remembered under. */
export interface At {
  doc: DocRef;
  photo: string;
}

export interface PlanDeps {
  /**
   * The document a call names, or the one in use, and the key it is remembered under. `by`: the
   * conversation the call belongs to.
   */
  locate(args: Args, by: string | undefined): Promise<At | undefined>;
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
const NOT_KEPT =
  'The checklist was not kept: nothing is open yet, and this connection can’t tell which document will be yours. Send it again with document once it is open.';
const CHECKED = 'plan_edit op=review checks the list, and so does saving.';
const NEXT = `Make these edits and nothing else. ${CHECKED}`;
/** For a list beside a plan of a mindset or for a design, which asks for more than its points. */
const NEXT_IN_PLAN = `The person asked for these points, so each has to be met; the plan says how to do the rest. ${CHECKED}`;

/** Calls after which the document may have another size. */
const RESIZES = new Set(['crop', 'resize', 'canvas_size', 'transform_image', 'history']);
/** The longest a check goes on reading text layers one by one, in ms. */
const READING = 3000;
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
  /** What it was to be checked for, where it needs a place for that. */
  wanted?: string;
  /** How a thing that should be white or gray looks now. */
  now?: string;
}

/** What a check found of one photo. */
export interface Checked {
  document: string;
  report: Report;
  images: readonly Image[];
  /** A mindset plans this edit. */
  mindset: boolean;
  /** The photo as it was checked, so that no one state is checked twice. */
  of: Readonly<Photo>;
  calls: number;
  written?: Size;
  /** The goals that one saved copy can meet and another not: its size and shape. */
  ofCopy: ReadonlySet<string>;
}

/** Whether `one` found something that is not in `two`. */
function saysMore({ report: one }: Checked, { report: two }: Checked): boolean {
  const open = new Set(two.points.filter((p) => p.result === 'not_met').map((p) => p.goal));
  return (
    one.points.some((p) => p.result === 'not_met' && !open.has(p.goal)) ||
    one.problems.some((x) => !two.problems.includes(x))
  );
}

/**
 * The checks of a list of steps with one more. A size that any saved copy of the photo has is met,
 * and a check that says nothing the later one does not is left out.
 */
export function withCheck(checks: readonly Checked[], next: Checked): Checked[] {
  const same = [...checks.filter((c) => c.of === next.of), next];
  const metBy = new Map<string, Judged>();
  for (const { report, ofCopy } of same) {
    for (const p of report.points) {
      if (p.result === 'met' && ofCopy.has(p.goal)) metBy.set(p.goal, p);
    }
  }
  const settled = (c: Checked): Checked =>
    c.of !== next.of
      ? c
      : {
          ...c,
          report: {
            ...c.report,
            points: c.report.points.map((p) =>
              p.result === 'met' || !c.ofCopy.has(p.goal) ? p : (metBy.get(p.goal) ?? p)
            ),
          },
        };
  const last = settled({ ...next, report: { ...next.report, again: same[0]!.report.again } });
  return [...checks.map(settled).filter((c) => c.of !== next.of || saysMore(c, last)), last];
}

/**
 * The answer to a checklist that was kept. `left`: how many of its points were not. `planned`: a
 * plan comes with it. `places`: what may be wrong with where they are. `placing`: whether a place
 * can still be given to a point that lacks one.
 */
function kept(
  points: readonly Listed[],
  documents: readonly string[],
  {
    left,
    planned,
    places,
    placing = false,
  }: { left: number; planned: boolean; places?: string | undefined; placing?: boolean }
): ToolResult {
  const lacking = points.flatMap((p, i) => (placing && p.wanted ? [i + 1] : []));
  const measured = lacking.length
    ? ` With a region, point${lacking.length > 1 ? 's' : ''} ${lacking.join(', ')} can be measured too.`
    : '';
  const then = (planned ? NEXT_IN_PLAN : NEXT) + measured;
  // Before it says to go on, or the edits are made first.
  const next = places ? `First: ${places}\nThen: ${then}` : then;
  const how = (p: Listed) =>
    p.check === 'look' ? `${p.wanted ? `${p.wanted}, ` : ''}by eye` : p.check.replace('_', ' ');
  const where = documents.length ? `for ${documents.join(', ')}` : 'for the document you make next';
  const less = left
    ? `${left} of the points sent ${left === 1 ? 'was' : 'were'} left out: a list holds ${MOST_POINTS}, and each needs a goal.`
    : undefined;
  const warnings = [less, places].filter((w) => w !== undefined);
  const text = [
    `Checklist kept ${where}:`,
    ...points.map((p, i) => `${i + 1}. ${p.goal} (${how(p)}${p.now ? `; now ${p.now}` : ''})`),
    ...(less ? [less] : []),
    next,
  ].join('\n');
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      checklist: points,
      ...(documents.length === 1 ? { document: documents[0] } : {}),
      ...(documents.length > 1 ? { documents } : {}),
      ...(warnings.length ? { warning: warnings.join(' ') } : {}),
      next,
    },
  };
}

export class PlanDesk {
  private readonly keeper = new PlanKeeper();

  constructor(private readonly deps: PlanDeps) {}

  forget(photo: string): void {
    this.keeper.forget(photo);
  }

  /** What each point of a photo's list asks for, also where it has no place to measure that in. */
  asked(photo: string): readonly string[] {
    return this.keeper.get(photo)?.list?.points.map(wishOf) ?? [];
  }

  forgetWhere(test: (photo: string) => boolean): void {
    this.keeper.forgetWhere(test);
  }

  rename(to: (photo: string) => string | undefined): void {
    this.keeper.rename(to);
  }

  /** The conversation the current call belongs to: read before anything is awaited. */
  by(): string | undefined {
    return this.deps.key();
  }

  endSession(key: string): void {
    this.keeper.endSession(key);
  }

  /**
   * The last call on a photo was taken back, by a step of its history that no one asked for as a
   * call of their own.
   */
  async tookBack(at: At): Promise<void> {
    const args = { op: 'undo', steps: 1 };
    const call = { verb: 'history', op: 'undo', args, said: {}, edits: true, repaired: [] };
    await this.follow(at, undefined, { ...call, moves: 'anew' });
  }

  /** What is known of a photo now. The answer puts that back. */
  mark(photo: string): () => void {
    return this.keeper.mark(photo);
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
  async write(
    args: Args,
    sent: readonly Point[],
    {
      by,
      fresh = false,
      left = 0,
      planned = false,
    }: { by: string | undefined; fresh?: boolean; left?: number; planned?: boolean }
  ): Promise<ToolResult> {
    const named = Array.isArray(args.documents) && args.documents.length ? args.documents : [];
    const at: (At & { sight: PlanSight; size: Size })[] = [];
    for (const document of fresh ? [] : named.length ? (named as unknown[]) : [args.document]) {
      const one = await this.deps.locate({ ...args, document }, by);
      const sight = one && (await this.deps.sight(one.doc));
      const size = sight && (await sizeOf(sight));
      if (size) {
        // One photo named twice is no set.
        if (!at.some((a) => a.photo === one!.photo)) at.push({ ...one!, sight: sight!, size });
      } else {
        const why = await sight?.unread();
        // The one in use that gives no reason may be of an editor that never tells a size.
        if (document === undefined ? why : why !== undefined) {
          const name = this.deps.nameOf(one!.doc);
          throw new VerbError(
            `The checklist was not kept: ${name} could not be read just now. ${why}`.trim(),
            'edit_failed'
          );
        }
        if (document === undefined) continue;
        throw new VerbError(
          `No open document is ${JSON.stringify(document)}. inspect what=documents lists them.`,
          'no_document'
        );
      }
    }
    if (!at.length) {
      if (by === undefined) {
        return {
          content: [{ type: 'text', text: NOT_KEPT }],
          structuredContent: { warning: NOT_KEPT },
        };
      }
      // A new design is not for the document in use, however that came to be open.
      const there = fresh ? await this.deps.locate({}, by).catch(() => undefined) : undefined;
      const points = fresh ? forEmptyPage(sent) : sent;
      this.keeper.keepForNext(by, points, fresh, there?.photo);
      return kept(points, [], { left, planned });
    }
    let listed: Listed[] = [];
    let places: string | undefined;
    let placing = false;
    for (const [i, { photo, sight, size }] of at.entries()) {
      const known = this.keeper.get(photo);
      const empty = known?.made === true && !known.edits;
      const points = empty ? forEmptyPage(sent) : sent;
      const first = i > 0 ? at[0]!.photo : undefined;
      // The first list is about the photo as it was first seen; a later one, about the photo now.
      // Handed in again before it was checked, a list is still about the photo as it was then.
      const there = known?.list && sameList(known.list, points, first) ? known.list : undefined;
      const look = !there && (!known?.start || known.list !== undefined || known.mindset);
      const now = look ? cellsIn(await sight.picture()) : undefined;
      const list = there ?? this.keeper.keep(photo, points, size, now, first);
      if (i > 0) continue;
      // Sent again as it was, the list is meant as it is.
      places = there ? undefined : placesOfPreview(points, size);
      placing = !empty;
      listed = points.map(({ goal, check, ...p }) => {
        const place = check === 'neutral' ? placeNow({ goal, check, ...p }, list) : undefined;
        const cells = now ?? list.base;
        const found = place && cells ? whitenessOf(cells, place).found : undefined;
        const { wanted } = p;
        return { goal, check, ...(wanted ? { wanted } : {}), ...(found ? { now: found } : {}) };
      });
    }
    return kept(
      listed,
      at.map(({ doc }) => this.deps.nameOf(doc)),
      { left, planned, places, placing }
    );
  }

  /** A mindset plans the edit of this document from here on: its critic judges the look. */
  async tookMindset(args: Args, by: string | undefined): Promise<void> {
    const at = await this.deps.locate(args, by);
    if (at) this.keeper.tookMindset(at.photo);
  }

  /**
   * The check of the document a call names, with its picture, or what there is to say in its place:
   * nothing where a mindset's own critic reviews it.
   */
  async review(
    args: Args,
    by: string | undefined
  ): Promise<{ checked: Checked } | { instead?: string }> {
    const at = await this.deps.locate(args, by);
    if (!at) return { instead: 'is not open' };
    const checked = await this.check(at, by, { review: true });
    if (checked) return { checked };
    const p = this.keeper.get(at.photo);
    if (p?.mindset) return {};
    const sight = await this.deps.sight(at.doc);
    if (!sight || !(await sizeOf(sight))) {
      const open = (await sight?.unread()) !== undefined;
      return { instead: open ? 'could not be read just now' : 'is not open' };
    }
    if (!this.toCheck(p)) return { instead: 'has no checklist and no edits' };
    return { instead: 'has no checklist; nothing is off in it' };
  }

  /** Whether a photo has a list, or edits that no mindset's critic checks. */
  private toCheck(p: Readonly<Photo> | undefined): boolean {
    return p !== undefined && (p.list !== undefined || (p.edits > 0 && !p.mindset));
  }

  /** Whether `checked` is of the photo as it is now, and of a copy of the same size. */
  stillHolds({ of, calls, written: was }: Checked, photo: string, written?: Size): boolean {
    const alike = was && written ? sameSize(was, written) : was === written;
    return of === this.keeper.get(photo) && calls === of.calls && alike;
  }

  /** Gives a photo the list that waits for it, where it is first met after the list was written. */
  private async adopt({ doc, photo }: At, by: string | undefined): Promise<void> {
    const waiting = this.keeper.waits(by, photo, 'met');
    if (!waiting) return;
    const sight = await this.deps.sight(doc);
    this.keeper.keep(photo, waiting, sight && (await sizeOf(sight)));
  }

  /**
   * Checks a photo: short at a save, with pictures in a review. Undefined when there is nothing to
   * check or to say, and when the photo was closed meanwhile.
   */
  async check(
    at: At,
    by: string | undefined,
    { written, review = false }: { written?: Size; review?: boolean } = {}
  ): Promise<Checked | undefined> {
    const { doc, photo } = at;
    await this.adopt(at, by);
    const p = this.keeper.get(photo);
    if (!p || !this.toCheck(p)) return undefined;
    const sight = await this.deps.sight(doc);
    if (!sight?.reached) return undefined;
    const strict = this.deps.strict();
    const picture = await sight.picture();
    const size = await sizeOf(sight);
    const reads = p.wrote || p.list?.points.some((x) => x.check === 'words');
    const until = Date.now() + READING;
    const texts = reads ? await sight.read.texts(() => Date.now() < until).catch(() => []) : [];
    // Another call may have closed the photo while this one read it.
    if (this.keeper.get(photo) !== p) return undefined;
    const now = cellsIn(picture);
    if (size) this.keeper.sized(photo, size);
    if (now) this.keeper.seen(photo, now, undefined, strict);
    const { list, mindset, edits, calls, shownAt, repaired } = p;
    const facts = {
      ...(now ? { now } : {}),
      ...(size ? { size } : {}),
      ...(written ? { written } : {}),
      smallerCopies: sight.smallerCopies,
      texts,
    };
    const judged = list ? list.points.map((x) => judge(x, list, facts)) : [];
    if (review && size) judged.push(...repaired.map((r) => repairToLookAt(r, size)));
    const first = list?.first === undefined ? undefined : this.keeper.get(list.first)?.last;
    const beside = first && now && besideFirst(lookOf(now), lookOf(first));
    if (beside) judged.push(beside);
    // What was shown since the last edit need not be asked for again.
    const points = review || shownAt !== edits ? judged : judged.filter((j) => j.result !== 'look');
    const problems = [
      // A mindset's own critic judges the light, the color and the page.
      ...(mindset
        ? []
        : [
            ...(now ? [...this.deps.standing(photo), this.keeper.cast(photo, strict)] : []),
            ...pageFaults(texts, size),
          ]),
    ].filter((x) => x !== undefined);
    const report = {
      points,
      problems,
      unlisted: !list,
      again: (list?.checked ?? 0) > 0,
      saving: !review,
    };
    this.keeper.checkedNow(photo, review);
    if (!told(report)) return undefined;
    const images = review ? imagesOf(picture) : [];
    for (const { region, result: verdict } of review && size ? points : []) {
      if (verdict !== 'look' || !region || images.length >= MOST_PICTURES) continue;
      const part = roomAround([region], size!);
      if (part) images.push(...imagesOf(await sight.picture(part)));
    }
    const ofCopy = new Set(
      (list?.points ?? [])
        .filter((x) => x.check === 'size' || x.check === 'shape')
        .map((x) => x.goal)
    );
    return {
      document: this.deps.nameOf(doc),
      report,
      images,
      mindset,
      of: p,
      calls,
      ...(written ? { written } : {}),
      ofCopy,
    };
  }

  /** The result with what checks found. Each is named where the answer is not about its document. */
  withChecks(result: ToolResult, checks: readonly Checked[]): ToolResult {
    if (!checks.length) return result;
    const about = result.structuredContent?.document;
    const named = checks.length > 1 || (about !== undefined && about !== checks[0]!.document);
    const text: string[] = [];
    const critics = checks.map(({ document, report }, i) => {
      const { said, next } = told(report)!;
      const later = checks.slice(i + 1).some((c) => c.document === document);
      const of = named ? ` of ${document}${later ? ' at an earlier save' : ''}` : '';
      text.push(`Critic${of}: ${said}`, ...(next ? [next] : []));
      const { points: checklist, problems } = report;
      return {
        document,
        ...(later ? { earlier_save: true } : {}),
        checklist,
        problems,
        ...(next ? { next } : {}),
      };
    });
    const pictures = checks.flatMap((c) => c.images.map((image) => ({ image, of: c.document })));
    if (checks.length > 1 && pictures.length > 1) {
      text.push(`The pictures, in this order: ${pictures.map((p) => p.of).join(', ')}.`);
    }
    return {
      ...result,
      content: [
        ...(result.content ?? []),
        { type: 'text', text: text.join('\n') },
        ...pictures.map((p) => p.image),
      ],
      structuredContent: {
        ...result.structuredContent,
        ...(critics.length === 1 ? { critic: critics[0] } : { critics }),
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
    { doc, photo }: At,
    by: string | undefined,
    call: {
      verb: string;
      op: string;
      args: Args;
      said: Args;
      edits: boolean;
      moves: Moves;
      repaired: readonly Box[];
    }
  ): Promise<void> {
    const { op, args, said, edits, moves, repaired } = call;
    const verb = call.verb === 'develop' && op === 'open_raw' ? 'open_photo' : call.verb;
    const came = verb === 'new_canvas' ? 'made' : verb === 'open_photo' ? 'opened' : 'met';
    const waiting = this.keeper.waits(by, photo, came);
    const sight =
      waiting || (RESIZES.has(verb) && this.keeper.get(photo)?.list)
        ? await this.deps.sight(doc)
        : undefined;
    const size = sight && (await sizeOf(sight));
    const left = verb === 'crop' ? ((said.region ?? args.region) as Box | undefined) : undefined;
    // A step goes over one call unless it says how many; a checkpoint, over any number.
    const steps = op === 'restore' ? undefined : typeof args.steps === 'number' ? args.steps : 1;
    this.keeper.did(photo, verb, edits, {
      repaired,
      moves,
      ...(steps === undefined ? {} : { steps }),
      ...(left ? { left } : {}),
      ...(size ? { size } : {}),
    });
    if (waiting) {
      this.keeper.keep(photo, came === 'made' ? forEmptyPage(waiting) : waiting, size);
    }
  }
}

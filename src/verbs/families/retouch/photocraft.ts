/**
 * The retouch family in PhotoCraft: Content-Aware Fill, a content-aware Patch and Content-Aware
 * Move on the area, the Healing Brush, Clone Stamp and Spot Healing Brush along strokes, each run
 * directly (src/editors/photocraft/paint.ts). generative_remove is Photoshop's own (Adobe Firefly).
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { findObjectsIn, type FoundObject } from '../../../editors/photocraft/objects.js';
import { boxesImage, detectIn } from '../../../editors/photocraft/scene.js';
import {
  contentAwareFill,
  contentAwareMove,
  healOrClone,
  patch,
  spotHeal,
  type Box,
  type Painted,
  type Pt,
} from '../../../editors/photocraft/paint.js';
import { knownObject, unknownObject } from '../../../detection/object-labels.js';
import { pickObject, selectObject } from '../../../editors/photocraft/select.js';
import { select } from '../../../editors/photocraft/steps.js';
import {
  direct,
  docIndex,
  E,
  blendName,
  refuseUnsupported,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';
import { smartNote } from './spec.js';
import { VerbError, type AdapterBindings } from '../../types.js';
import { findArgs, foundObjects, growFor, OVERLAP_SHARE, PART_OF_SHARE } from './photoshop.js';

const painted = (what: string, p: Painted, more: Args = {}) =>
  result(
    `${what} ${p.copy ? `on a copy, "${p.layer}"` : `on "${p.layer}"`}.${smartNote(p.smart)}`,
    {
      layer: p.layer,
      ...more,
    }
  );

const offsetOf = (a: Args): Pt => {
  const [dx, dy] = a.offset_px as number[];
  return [Number(dx), Number(dy)];
};

/** move and patch need somewhere else to go, or to sample from. */
function moving(a: Args): Pt {
  const o = offsetOf(a);
  if (o[0] === 0 && o[1] === 0) {
    throw new VerbError(
      `offset_px [0, 0] points at the area itself: give how far away ${a.op === 'move' ? 'the content goes' : 'the clean pixels are'}.`,
      'bad_input',
      { fields: ['offset_px'] }
    );
  }
  return o;
}

const region = (a: Args) => a.region as Box | undefined;

// ── fill, with an object by name ──

const boxOf = (b: FoundObject['bbox']): Box => ({
  x: Math.round(b[0]),
  y: Math.round(b[1]),
  width: Math.round(b[2] - b[0]),
  height: Math.round(b[3] - b[1]),
});

const share = (a: FoundObject['bbox'], b: FoundObject['bbox']) => {
  const x = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const y = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return (x * y) / Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
};

interface Target {
  label: string;
  picked: FoundObject[];
  around: 'box' | 'outline';
  why: string;
}

/** The object `a.object` names, and whether its box or its outline is replaced (as in Photoshop). */
async function objectTarget(a: Args, index: number): Promise<Target> {
  if (a.region !== undefined) throw new VerbError('Give object or region, not both.', 'bad_input');
  const o = a.object as { label: string; which?: string; min_confidence?: number; max_px?: number };
  if (o.max_px !== undefined) {
    throw new VerbError(
      'PhotoCraft’s object finder always looks at the whole image: leave out object.max_px.',
      'unsupported_field',
      { editor: E, fields: ['object.max_px'] }
    );
  }
  const words = o.label.trim();
  const label = knownObject(words);
  if (!label) {
    throw new VerbError(
      `${unknownObject(words)} Or look at a preview and give a region around it instead.`,
      'bad_input',
      { fields: ['object.label'] }
    );
  }
  const { objects } = await findObjectsIn(photoCraft(), index, o.min_confidence ?? 0.4);
  const found = objects.filter((x) => x.label === label);
  if (!found.length) {
    const seen = [...new Set(objects.map((x) => x.label))];
    throw new VerbError(
      `No ${label} found${seen.length ? ` (found: ${seen.join(', ')})` : ''}. Look at a preview and give a region around it instead.`,
      'bad_input'
    );
  }
  const which = o.which ?? 'best';
  const one = which === 'all' ? undefined : pickObject(found, which);
  const picked = which === 'all' ? found : one ? [one] : [];
  if (!picked.length) {
    throw new VerbError(`Only ${found.length} ${label} found; there is no ${which}.`, 'bad_input');
  }
  const want = String(a.around ?? 'auto');
  // auto: the box, unless another found object covers part of it. A find lying mostly inside one
  // being removed is part of it (or the same thing seen twice) and goes with it.
  const other = objects.find(
    (f) =>
      !picked.includes(f) &&
      !picked.some((p) => share(p.bbox, f.bbox) > PART_OF_SHARE) &&
      picked.some((p) => share(f.bbox, p.bbox) > OVERLAP_SHARE)
  );
  const its = picked.length > 1 ? 'their' : 'its';
  if (want === 'box' || (want === 'auto' && !other)) {
    return {
      label,
      picked,
      around: 'box',
      why: want === 'auto' ? `nothing else found overlaps ${its} box` : 'around=box',
    };
  }
  return {
    label,
    picked,
    around: 'outline',
    why: want === 'auto' ? `a ${other!.label} overlaps ${its} box` : 'around=outline',
  };
}

const fill = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  if (a.object === undefined && a.around !== undefined) {
    throw new VerbError('around goes with object: leave it out, or name the object.', 'bad_input');
  }
  const inPlace = a.in_place === true;
  if (inPlace) {
    refuseUnsupported(
      a,
      ['opacity', 'blend_mode'],
      'sets opacity and blend on the fill’s own layer: leave out in_place'
    );
  }
  const blend = blendName(a.blend_mode, 'layer');
  const t = a.object !== undefined ? await objectTarget(a, index) : undefined;
  const boxes = t?.around === 'box' ? t.picked.map((p) => boxOf(p.bbox)) : undefined;
  const pc = photoCraft();
  const outline =
    t?.around === 'outline'
      ? async () => {
          for (const [i, p] of t.picked.entries()) {
            await selectObject(
              pc,
              index,
              { box: p.bbox },
              { combine: i === 0 ? 'replace' : 'add' }
            );
          }
          await pc.run('Grow', [
            select.modify('expand', growFor(t.picked.map((p) => boxOf(p.bbox)))),
          ]);
        }
      : undefined;
  const p = await contentAwareFill(pc, index, str(a.layer), {
    region: region(a),
    ...(boxes ? { boxes } : {}),
    ...(outline ? { select: outline } : {}),
    colorAdaptation: a.color_adaptation !== false,
    rotate: a.rotate === true,
    scale: a.scale === true,
    mirror: a.mirror === true,
    ...(a.opacity !== undefined ? { opacity: Number(a.opacity) / 100 } : {}),
    ...(blend ? { blend } : {}),
    inPlace,
  });
  if (!t) return painted('Filled', p);
  const what = t.picked.length > 1 ? `${t.picked.length} ${t.label} objects` : `the ${t.label}`;
  const part =
    t.around === 'box'
      ? t.picked.length > 1
        ? 'their whole boxes'
        : 'its whole box'
      : t.picked.length > 1
        ? 'their outlines'
        : 'its outline';
  return result(
    `Removed ${what}, replacing ${part} (${t.why}), ${p.copy ? `on a new layer "${p.layer}"` : `on "${p.layer}"`}.${smartNote(p.smart)}`,
    {
      layer: p.layer,
      object: t.label,
      count: t.picked.length,
      around: t.around,
      boxes: t.picked.map((x) => boxOf(x.bbox)),
    }
  );
});

// ── patch and move ──

const PATCH_ONLY_PS = ['smoothing', 'respect_transparency'];

const findObjects = direct(async (a, ctx) => {
  const { kind, face, object } = findArgs(a);
  const d = await detectIn(photoCraft(), docIndex(ctx), {
    faces: kind !== 'objects',
    objects: kind !== 'faces',
    ...(face !== undefined ? { faceThreshold: Number(face) } : {}),
    ...(object !== undefined ? { objectThreshold: Number(object) } : {}),
    ...(a.max_objects !== undefined ? { maxObjects: Number(a.max_objects) } : {}),
    ...(a.max_px !== undefined ? { maxPx: Number(a.max_px) } : {}),
  });
  return foundObjects(
    {
      content:
        a.show_boxes === true
          ? [{ type: 'image', data: boxesImage(d), mimeType: 'image/jpeg' }]
          : [],
      structuredContent: { ...d.mapped },
    },
    a
  );
});

export const photocraftRetouch: AdapterBindings = {
  find_objects: { default: findObjects },
  retouch: {
    fill,
    patch: direct(async (a, ctx) => {
      refuseUnsupported(a, PATCH_ONLY_PS, 'has no such setting on its content-aware Patch');
      const p = await patch(photoCraft(), docIndex(ctx), str(a.layer), {
        region: region(a),
        offset: moving(a),
        structure: Number(a.structure ?? 5),
        color: Number(a.color_amount ?? 5),
        ...(a.sample_all_layers !== undefined
          ? { sampleAllLayers: a.sample_all_layers === true }
          : {}),
        useSource: a.use_source !== false,
        inPlace: a.in_place === true,
      });
      return painted('Patched', p);
    }),
    move: direct(async (a, ctx) => {
      refuseUnsupported(
        a,
        [...PATCH_ONLY_PS, 'reshuffle'],
        'has no such setting on its Content-Aware Move'
      );
      const p = await contentAwareMove(photoCraft(), docIndex(ctx), str(a.layer), {
        region: region(a),
        offset: moving(a),
        structure: Number(a.structure ?? 4),
        color: Number(a.color_amount ?? 5),
        ...(a.sample_all_layers !== undefined
          ? { sampleAllLayers: a.sample_all_layers === true }
          : {}),
        inPlace: a.in_place === true,
      });
      return painted('Moved', p);
    }),
    heal: direct(async (a, ctx) => {
      refuseUnsupported(a, ['brush'], 'has no brush presets on its Healing Brush here');
      const p = await healOrClone(photoCraft(), docIndex(ctx), str(a.layer), 'heal', brushOf(a));
      return painted('Healed', p);
    }),
    clone: direct(async (a, ctx) => {
      refuseUnsupported(a, ['brush'], 'has no brush presets on its Clone Stamp here');
      const p = await healOrClone(photoCraft(), docIndex(ctx), str(a.layer), 'clone', {
        ...brushOf(a),
        ...(str(a.source_layer) !== undefined ? { sourceLayer: str(a.source_layer) } : {}),
      });
      return painted('Cloned', p);
    }),
    spot_heal: direct(async (a, ctx) => {
      const spots = (a.spots as Array<{ x: number; y: number; radius_px: number }>).map((s) => ({
        x: s.x,
        y: s.y,
        radius: s.radius_px,
      }));
      const p = await spotHeal(
        photoCraft(),
        docIndex(ctx),
        str(a.layer),
        spots,
        a.in_place === true
      );
      return painted(`Healed ${spots.length} spot${spots.length === 1 ? '' : 's'}`, p);
    }),
  },
};

function brushOf(a: Args) {
  return {
    points: (a.points as number[][]).map(([x, y]) => [Number(x), Number(y)] as Pt),
    offset: offsetOf(a),
    size: Math.max(1, Math.round(Number(a.size_px ?? 20))),
    ...(a.hardness_pct !== undefined ? { hardness: Number(a.hardness_pct) } : {}),
    ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
    ...(a.flow !== undefined ? { flow: Number(a.flow) } : {}),
    inPlace: a.in_place === true,
  };
}

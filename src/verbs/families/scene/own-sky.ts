/**
 * replace_sky without an editor's own sky tool: the sky is selected by our model, the new one is
 * placed over it, and that selection becomes its mask. The photo itself is not touched, so its
 * light stays what it was, and the answer says so.
 */
import { randomUUID } from 'node:crypto';
import type { ToolResult } from '../../../core/tool-registry.js';
import { photoFacts } from '../../../files/photo-facts.js';
import { PathArgumentError, requireLocalImagePath } from '../../../utils/local-path.js';
import { editorLabelFor, ok, refuseFields, sc } from '../../adapters/util.js';
import { VerbError, type BindContext, type EditorId } from '../../types.js';
import type { Box, CutOutKit } from '../layers/cut-out.js';

type Args = Record<string, unknown>;

export interface OwnSkyKit {
  measure: CutOutKit['measure'];
  /** Select the sky of `ctx.doc` with our model, and nothing else. */
  pick(ctx: BindContext): Promise<void>;
  /** Placing a picture drops the selection here, so it waits in a channel. */
  placingDeselects?: true;
}

export interface NewSky {
  file: unknown;
  /** A sky and nothing else, down to its horizon; any other picture may have ground at its foot. */
  onlySky?: boolean;
}

/** What only an editor's own sky tool can do: it takes a model that relights the photo. */
export const RELIT = [
  'sky_brightness',
  'sky_warmth',
  'harmonize_pct',
  'foreground_light_pct',
  'edge_light_pct',
] as const;

/** Where a `picture`-sized sky goes to cover `sky` without being stretched. */
export function coverSky(
  picture: { width: number; height: number },
  sky: Box,
  onlySky = false
): Box {
  const k = Math.max(sky.width / picture.width, sky.height / picture.height);
  const width = Math.ceil(picture.width * k);
  const height = Math.ceil(picture.height * k);
  return {
    x: Math.round(sky.x + (sky.width - width) / 2),
    y: onlySky ? Math.round(sky.y + sky.height - height) : Math.round(sky.y),
    width,
    height,
  };
}

/** The edge fields in pixels: they mean the same share of a small photo and a large one. */
export function edgePixels(a: Args, longSide: number): { feather: number; grow: number } {
  // The mask comes with the photo's own soft edge, so nothing is added by default.
  const fade = Math.max(0, Number(a.fade_edge ?? 50) - 50) / 50;
  const shift = Number(a.shift_edge ?? 0) / 100;
  return {
    feather: Math.round((fade * longSide) / 30) / 10,
    grow: Math.round((shift * longSide) / 200),
  };
}

export async function placeOwnSky(
  a: Args,
  ctx: BindContext,
  kit: OwnSkyKit,
  sky: NewSky
): Promise<ToolResult> {
  if (typeof sky.file !== 'string') {
    throw new VerbError('Give sky_file: a picture of the new sky.', 'bad_input', {
      fields: ['sky_file'],
    });
  }
  let file: string;
  try {
    file = requireLocalImagePath('sky_file', sky.file);
  } catch (e) {
    if (!(e instanceof PathArgumentError)) throw e;
    throw new VerbError(e.message, 'bad_input', { fields: ['sky_file'] });
  }
  const { width, height } = await photoFacts(file);
  if (!width || !height) {
    throw new VerbError(
      `No picture can be read at ${file}. Give a JPEG or PNG as sky_file.`,
      'bad_input',
      { fields: ['sky_file'] }
    );
  }

  const { beside, doc } = ctx;
  if (!beside || !doc) throw new VerbError('No photo to put the sky in.', 'no_document');
  const run = async (verb: string, op: string, args: Args): Promise<Args> => {
    const r = await beside.run(verb, op, args, doc);
    if (!r.isError) return sc(r);
    const said = r.content?.find((c) => c.type === 'text');
    throw new VerbError(
      said?.type === 'text' ? said.text : 'The sky could not be replaced.',
      'edit_failed'
    );
  };

  let layer: string | undefined;
  const kept = kit.placingDeselects ? `editmamei-sky-${randomUUID().slice(0, 8)}` : undefined;
  let saved = false;
  try {
    await kit.pick(ctx);
    const photo = await kit.measure(ctx);
    const { feather, grow } = edgePixels(a, Math.max(photo.width, photo.height));
    if (grow) {
      await run('modify_selection', grow > 0 ? 'expand' : 'contract', { px: Math.abs(grow) });
    }
    if (feather) await run('modify_selection', 'feather', { px: feather });
    const { box } = await kit.measure(ctx);
    if (!box) throw new VerbError('No sky was found in this photo.', 'edit_failed');
    const to = coverSky({ width, height }, box, sky.onlySky);
    if (kept) {
      await run('saved_selection', 'save', { name: kept });
      saved = true;
    }
    const name = typeof a.sky_name === 'string' ? a.sky_name : 'Sky';
    const placed = await run('place_image', 'file', {
      file_path: file,
      at: [to.x, to.y],
      width_px: to.width,
      height_px: to.height,
      name,
    });
    layer = typeof placed.layer === 'string' ? placed.layer : name;
    if (kept) await run('saved_selection', 'load', { name: kept });
    await run('layer_mask', 'create', { layer, source: 'selection' });
  } catch (e) {
    if (layer) await run('layer', 'delete', { layer }).catch(() => undefined);
    throw e;
  } finally {
    if (saved) await run('saved_selection', 'delete', { name: kept }).catch(() => undefined);
    await run('select', 'none', {}).catch(() => undefined);
  }

  const left = RELIT.filter((f) => a[f] !== undefined);
  const note = [
    ...(left.length ? [`${left.join(', ')} did nothing here.`] : []),
    'The photo’s own light is as it was: if a preview shows the two don’t match, warm, cool or darken one of them with add_adjustment.',
  ].join(' ');
  return ok(
    `Replaced the sky: "${layer}" is a layer of its own, and its mask can still be changed. ${note}`,
    { replaced: true, layer, cut_by: 'editmamei', note }
  );
}

/** replace_sky for an editor with no skies of its own and nothing that relights a photo to match one. */
export function placeSkyFile(
  a: Args,
  ctx: BindContext,
  kit: OwnSkyKit,
  editor: EditorId,
  label: string
): Promise<ToolResult> {
  refuseFields([editor, editorLabelFor(ctx, label)], 'replace_sky', a, [
    'op',
    'document',
    'sky_file',
    'sky_name',
    'shift_edge',
    'fade_edge',
  ]);
  return placeOwnSky(a, ctx, kit, { file: a.sky_file });
}

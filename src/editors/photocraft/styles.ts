/**
 * layer_style in PhotoCraft. PhotoCraft runs each style as `layer.layerStyle.<kind>`, and a run
 * without `add` rebuilds that style from PhotoCraft's defaults plus the params sent: a partial
 * change would reset the rest. PhotoCraft has no read for a style's settings either, so the
 * settings the verb wrote are kept in the layer's own XMP, and a change merges into them.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { findWorkLayer, type FoundLayer } from './layers.js';
import { layers, step, type Step } from './steps.js';

export type Style =
  'drop_shadow' | 'inner_shadow' | 'outer_glow' | 'inner_glow' | 'stroke' | 'color_overlay';

/** A style's settings in the verb's own field names. */
export type StyleSettings = Record<string, unknown>;

const COMMAND: Record<Style, string> = {
  drop_shadow: 'layer.layerStyle.dropShadow',
  inner_shadow: 'layer.layerStyle.innerShadow',
  outer_glow: 'layer.layerStyle.outerGlow',
  inner_glow: 'layer.layerStyle.innerGlow',
  stroke: 'layer.layerStyle.stroke',
  color_overlay: 'layer.layerStyle.colorOverlay',
};

/** Each style's name in doc_inspect's effects list. */
export const STYLE_KIND: Record<Style, string> = {
  drop_shadow: 'Drop Shadow',
  inner_shadow: 'Inner Shadow',
  outer_glow: 'Outer Glow',
  inner_glow: 'Inner Glow',
  stroke: 'Stroke',
  color_overlay: 'Color Overlay',
};

/** The parts that never change: the blend, and PhotoCraft's own switches. */
const FIXED: Record<Style, Record<string, unknown>> = {
  drop_shadow: { blend: 'multiply', noise: 0, antiAlias: false },
  inner_shadow: { blend: 'multiply', noise: 0, antiAlias: false },
  outer_glow: { blend: 'screen', noise: 0, antiAlias: false, technique: 'softer', range: 50 },
  inner_glow: { blend: 'screen', noise: 0, antiAlias: false, technique: 'softer', range: 50 },
  stroke: { blend: 'normal' },
  color_overlay: { blend: 'normal' },
};

/** The command params for a style's whole settings. */
export function styleParams(style: Style, s: StyleSettings): Record<string, unknown> {
  const p: Record<string, unknown> = { ...FIXED[style] };
  if (s.color !== undefined) p.color = s.color;
  if (s.opacity !== undefined) p.opacity = Number(s.opacity);
  if (s.size_px !== undefined) p.size = Number(s.size_px);
  if (s.spread_percent !== undefined) {
    // Photoshop's one slider is a spread outside the layer and a choke inside it.
    p[style === 'inner_shadow' || style === 'inner_glow' ? 'choke' : 'spread'] = Number(
      s.spread_percent
    );
  }
  if (s.distance_px !== undefined) p.distance = Number(s.distance_px);
  if (s.angle_degrees !== undefined) {
    p.angle = Number(s.angle_degrees);
    // The angle stays this layer's own, not the document's shared light.
    if (style === 'drop_shadow') p.useGlobalLight = false;
  }
  if (s.position !== undefined) p.position = s.position;
  return p;
}

// ── The record in the layer's XMP ──

const NS = 'https://editmamei.com/ns/layer/1.0/';
const ATTR = 'editmamei:layerStyles';

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeXml = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const ATTR_RE = new RegExp(`${ATTR}="([^"]*)"`);

/** The style settings recorded in an XMP packet; empty when there are none or they don't parse. */
export function readRecord(packet: string | null | undefined): Record<string, StyleSettings> {
  const m = packet ? ATTR_RE.exec(packet) : null;
  if (!m) return {};
  try {
    const v = JSON.parse(unescapeXml(m[1]!)) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, StyleSettings>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The packet with `record` written in, keeping everything else in it; undefined when the packet
 * is one this can't add to without rewriting it.
 */
export function writeRecord(
  packet: string | null | undefined,
  record: Record<string, StyleSettings>
): string | undefined {
  const value = escapeXml(JSON.stringify(record));
  if (packet && ATTR_RE.test(packet)) return packet.replace(ATTR_RE, `${ATTR}="${value}"`);
  const description = `<rdf:Description rdf:about="" xmlns:editmamei="${NS}" ${ATTR}="${value}"/>`;
  if (!packet) {
    return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${description}</rdf:RDF></x:xmpmeta>`;
  }
  const end = packet.lastIndexOf('</rdf:RDF>');
  if (end < 0) return undefined;
  return packet.slice(0, end) + description + packet.slice(end);
}

async function packetOf(pc: PhotoCraftBackend, l: FoundLayer): Promise<string | null> {
  if (l.raw.hasXmp !== true) return null;
  const r = await pc.command<{ rawData?: string | null }>('layer.xmpMetadata', { layer: l.id });
  return r?.rawData ?? null;
}

/** The step that writes `record` into layer `l`'s XMP, if its packet can take it. */
function recordStep(
  l: FoundLayer,
  packet: string | null,
  record: Record<string, StyleSettings>
): Step[] {
  const next = writeRecord(packet, record);
  return next === undefined ? [] : [step('layer.xmpMetadata', { layer: l.id, rawData: next })];
}

/** The styles on a layer, in PhotoCraft's effects order. */
function kindsOf(l: FoundLayer): Array<{ kind: string; enabled: boolean }> {
  const fx = l.raw.effects as { items?: Array<{ kind: string; enabled: boolean }> } | undefined;
  return fx?.items ?? [];
}

const styleOfKind = (kind: string) =>
  (Object.keys(STYLE_KIND) as Style[]).find((s) => STYLE_KIND[s] === kind);

async function styled(pc: PhotoCraftBackend, index: number, layerName: string | undefined) {
  const l = await findWorkLayer(pc, index, layerName);
  return { l, packet: await packetOf(pc, l) };
}

/** Add `style` with its whole settings, replacing the one the layer has. */
export async function addStyle(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  style: Style,
  settings: StyleSettings
): Promise<{ layer: string }> {
  return pc.verbCall(async () => {
    const { l, packet } = await styled(pc, index, layerName);
    const record = { ...readRecord(packet), [style]: settings };
    await pc.run(`Layer Style: ${STYLE_KIND[style]}`, [
      layers.target(l.id),
      step(COMMAND[style], styleParams(style, settings)),
      ...recordStep(l, packet, record),
    ]);
    return { layer: l.name };
  });
}

/** Change only `changes` on a style the layer has, from the settings the verb recorded. */
export async function setStyle(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  style: Style,
  changes: StyleSettings
): Promise<{ layer: string; settings: StyleSettings }> {
  return pc.verbCall(async () => {
    const { l, packet } = await styled(pc, index, layerName);
    if (!kindsOf(l).some((k) => k.kind === STYLE_KIND[style])) {
      throw new PhotoCraftError(
        `"${l.name}" has no ${style}: add it with op add. Nothing was changed.`,
        'bad_input'
      );
    }
    const record = readRecord(packet);
    const was = record[style];
    if (!was) {
      throw new PhotoCraftError(
        `PhotoCraft can't read the settings of the ${style} on "${l.name}" (it wasn't added through Editmamei), so changing a few would reset the rest. Use op add with every setting instead. Nothing was changed.`,
        'bad_input'
      );
    }
    const settings = { ...was, ...changes };
    await pc.run(`Layer Style: ${STYLE_KIND[style]}`, [
      layers.target(l.id),
      step(COMMAND[style], styleParams(style, settings)),
      ...recordStep(l, packet, { ...record, [style]: settings }),
    ]);
    return { layer: l.name, settings };
  });
}

/** Remove one style, keeping the others. */
export async function removeStyle(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  style: Style
): Promise<{ layer: string }> {
  return pc.verbCall(async () => {
    const { l, packet } = await styled(pc, index, layerName);
    const at = kindsOf(l).findIndex((k) => k.kind === STYLE_KIND[style]);
    if (at < 0) {
      throw new PhotoCraftError(`"${l.name}" has no ${style}. Nothing was changed.`, 'bad_input');
    }
    const record = readRecord(packet);
    const had = style in record;
    delete record[style];
    await pc.run('Delete Effect', [
      step('layer.layerStyle.clear', { layer: l.id, effect: at }),
      ...(had ? recordStep(l, packet, record) : []),
    ]);
    return { layer: l.name };
  });
}

/** Remove every style. */
export async function clearStyles(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ layer: string; cleared: boolean }> {
  return pc.verbCall(async () => {
    const { l, packet } = await styled(pc, index, layerName);
    if (!kindsOf(l).length) return { layer: l.name, cleared: false };
    const had = Object.keys(readRecord(packet)).length > 0;
    await pc.run('Clear Layer Style', [
      step('layer.layerStyle.clear', { layer: l.id }),
      ...(had ? recordStep(l, packet, {}) : []),
    ]);
    return { layer: l.name, cleared: true };
  });
}

export interface ListedStyle {
  style: Style;
  enabled: boolean;
  /** The settings as Editmamei last wrote them; absent for a style added in PhotoCraft itself. */
  settings?: StyleSettings;
}

/** The styles on a layer: the verb's six with their recorded settings, and any others by name. */
export async function listStyles(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ layer: string; styles: ListedStyle[]; other: string[] }> {
  const { l, packet } = await styled(pc, index, layerName);
  const record = readRecord(packet);
  const styles: ListedStyle[] = [];
  const other: string[] = [];
  for (const k of kindsOf(l)) {
    const style = styleOfKind(k.kind);
    if (!style) other.push(k.kind);
    else
      styles.push({
        style,
        enabled: k.enabled,
        ...(record[style] ? { settings: record[style] } : {}),
      });
  }
  return { layer: l.name, styles, other };
}

// ── smart_object ──

/** Wrap a layer in a smart object, in place. */
export async function convertToSmartObject(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ layer: string; layerId: number }> {
  return pc.verbCall(async () => {
    const l = await findWorkLayer(pc, index, layerName);
    if (l.kind === 'Smart Object') {
      throw new PhotoCraftError(`"${l.name}" is a smart object already.`, 'bad_input');
    }
    const [r] = await pc.run('Convert to Smart Object', [
      step('layer.smartObjects.convertToSmartObject', { layer: l.id }),
    ]);
    const id = (r as { layer?: number } | null)?.layer ?? l.id;
    return { layer: l.name, layerId: id };
  });
}

/**
 * A smart object copy with contents of its own. A plain duplicate shares its contents with the
 * original; wrapping the duplicate in a smart object of its own gives it a separate copy.
 */
export async function copySmartObject(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ layer: string; layerId: number }> {
  return pc.verbCall(async () => {
    const l = await findWorkLayer(pc, index, layerName);
    if (l.kind !== 'Smart Object') {
      throw new PhotoCraftError(
        `"${l.name}" is not a smart object: smart_object convert makes it one.`,
        'bad_input'
      );
    }
    const name = `${l.name} copy`;
    const [d] = await pc.run('Duplicate Layer', [layers.duplicate(l.id, name)]);
    const copy = (d as { layer?: number } | null)?.layer;
    if (copy === undefined) throw new PhotoCraftError('PhotoCraft made no copy.', 'command_failed');
    const [r] = await pc.run('Convert to Smart Object', [
      step('layer.smartObjects.convertToSmartObject', { layer: copy }),
    ]);
    return { layer: name, layerId: (r as { layer?: number } | null)?.layer ?? copy };
  });
}

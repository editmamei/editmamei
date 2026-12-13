/**
 * Text true only where an editor of one place is loaded. A spec string marks such a segment
 * `⟦desktop|…⟧` or `⟦hosted|…⟧`; the served surface keeps the segment's text where an editor of
 * that place is registered and drops it elsewhere. Desktop's surface reads as it did before the
 * marks: its segments unwrap to the original text.
 */
import type { EditorDescription } from './editors.js';

export type Place = EditorDescription['place'];

const MARK = /⟦(desktop|hosted)\|([^⟦⟧]*)⟧/g;

/**
 * How a host's surface reads: the places its editors run in, and the built-in editors whose
 * bindings one of its editors took (derive) without loading them, named as that editor instead.
 */
export interface SurfaceText {
  places: ReadonlySet<Place>;
  renames?: readonly (readonly [from: string, to: string])[];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One string with its marks resolved and its renames applied. */
export function forPlaces(text: string, surface: SurfaceText): string {
  let out = text.includes('⟦')
    ? text.replace(MARK, (_m, place: Place, inner: string) =>
        surface.places.has(place) ? inner : ''
      )
    : text;
  for (const [from, to] of surface.renames ?? []) {
    out = out.replace(new RegExp(`\\b${escape(from)}\\b`, 'g'), to);
  }
  return out;
}

/** Every string in a spec (plain objects and arrays, deep) resolved for `surface`; functions kept. */
export function resolvePlaces<T>(value: T, surface: SurfaceText): T {
  if (typeof value === 'string') return forPlaces(value, surface) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => resolvePlaces(v, surface)) as T;
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolvePlaces(v, surface);
    return out as T;
  }
  return value;
}

/** Whether any string in `value` carries a mark: most specs carry none and are served as they are. */
export function hasPlaceMarks(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('⟦');
  if (Array.isArray(value)) return value.some(hasPlaceMarks);
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.values(value).some(hasPlaceMarks);
  }
  return false;
}

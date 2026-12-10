/** Calls in the shapes an AI sends without reading the guide are read as the verb's own. */
import { describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { normalizeCall } from '@editmamei/verbs/check-args.ts';
import type { VerbSpec } from '@editmamei/verbs/types.ts';

function verb(name: string): VerbSpec {
  const v = CORE_VERBS.find((x) => x.name === name);
  if (!v) throw new Error(`no verb ${name}`);
  return v;
}

describe('normalizeCall', () => {
  it('reads op as the op field when the verb names it otherwise', () => {
    expect(normalizeCall(verb('inspect'), { op: 'layers' })).toEqual({ what: 'layers' });
  });

  it('keeps what when both op and what are sent', () => {
    expect(normalizeCall(verb('inspect'), { op: 'layers', what: 'document' })).toEqual({
      op: 'layers',
      what: 'document',
    });
  });

  it('parses an object sent as a JSON string', () => {
    const out = normalizeCall(verb('retouch'), {
      op: 'fill',
      region: '{"x":10,"y":20,"width":30,"height":40}',
    });
    expect(out.region).toEqual({ x: 10, y: 20, width: 30, height: 40 });
  });

  it('parses a list sent as a JSON string', () => {
    const out = normalizeCall(verb('place_image'), { file_path: 'C:/a.png', at: '[5, 6]' });
    expect(out.at).toEqual([5, 6]);
  });

  it('leaves a string that is not JSON for the check to name', () => {
    const out = normalizeCall(verb('retouch'), { op: 'fill', region: '{x: 10' });
    expect(out.region).toBe('{x: 10');
  });

  it('leaves a plain string field alone even when it looks like JSON', () => {
    const out = normalizeCall(verb('place_image'), { file_path: 'C:/a.png', name: '[draft]' });
    expect(out.name).toBe('[draft]');
  });

  it('drops a format that agrees with the extension', () => {
    expect(
      normalizeCall(verb('export_photo'), { file_path: 'C:/o/a.JPG', format: 'jpeg' })
    ).toEqual({ file_path: 'C:/o/a.JPG' });
    expect(
      normalizeCall(verb('export_photo'), { file_path: 'C:/o/a.tiff', format: '.tif' })
    ).toEqual({ file_path: 'C:/o/a.tiff' });
  });

  it('refuses a format that disagrees with the extension, saying how to fix it', () => {
    expect(() =>
      normalizeCall(verb('export_photo'), { file_path: 'C:/o/a.png', format: 'jpg' })
    ).toThrow(/format jpg doesn't match file_path's \.png: the extension picks the format/);
    expect(() =>
      normalizeCall(verb('export_photo'), { file_path: 'C:/o/a', format: 'png' })
    ).toThrow(/which has no extension/);
  });

  it('runs the default op for a call with no op and no field', () => {
    expect(normalizeCall(verb('inspect'), {})).toEqual({ what: 'document' });
    expect(normalizeCall(verb('inspect'), { document: 'ps:3' })).toEqual({
      document: 'ps:3',
      what: 'document',
    });
  });

  it('infers the op when exactly one takes every field given', () => {
    expect(normalizeCall(verb('transform_layer'), { layer: 'Logo', to: [10, 20] }).op).toBe('move');
    expect(normalizeCall(verb('transform_layer'), { percent: 50 }).op).toBe('scale');
  });

  it('never guesses an op that deletes or flattens', () => {
    expect(
      normalizeCall(verb('manage_filters'), { layer: 'Photo', filter_ids: [1, 2] }).op
    ).toBeUndefined();
  });

  it('leaves the op out when the fields fit more than one', () => {
    expect(normalizeCall(verb('transform_layer'), { anchor: 'center' }).op).toBeUndefined();
    expect(normalizeCall(verb('transform_layer'), { layer: 'Logo' }).op).toBeUndefined();
  });

  it('reads a size sent as [width, height], as a list or a string', () => {
    expect(normalizeCall(verb('text'), { op: 'create', box: [420, 340] }).box).toEqual({
      width: 420,
      height: 340,
    });
    expect(normalizeCall(verb('text'), { op: 'create', box: '[420, 340]' }).box).toEqual({
      width: 420,
      height: 340,
    });
    expect(normalizeCall(verb('text'), { op: 'create', box: [420] }).box).toEqual({ width: 420 });
  });

  it('leaves a size list that is not one or two numbers for the check', () => {
    expect(normalizeCall(verb('text'), { op: 'create', box: [1, 2, 3] }).box).toEqual([1, 2, 3]);
  });

  it('does not touch the caller\u2019s object', () => {
    const given = { op: 'layers' };
    normalizeCall(verb('inspect'), given);
    expect(given).toEqual({ op: 'layers' });
  });

  it('reads a field the op lacks as the one it takes, when only that can be meant', () => {
    expect(normalizeCall(verb('layer'), { op: 'delete', name: 'Glow' })).toEqual({
      op: 'delete',
      layer: 'Glow',
    });
    expect(normalizeCall(verb('modify_selection'), { op: 'expand', amount_px: 8 })).toEqual({
      op: 'expand',
      px: 8,
    });
    // An op that takes name keeps it; a call giving both is left for the check to judge.
    expect(normalizeCall(verb('layer'), { op: 'create', name: 'New' })).toEqual({
      op: 'create',
      name: 'New',
    });
    expect(normalizeCall(verb('layer'), { op: 'delete', name: 'A', layer: 'B' })).toEqual({
      op: 'delete',
      name: 'A',
      layer: 'B',
    });
  });
});

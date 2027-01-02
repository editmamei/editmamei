import { describe, expect, it } from 'vitest';
import {
  EDITOR_TIERS,
  OP_TIERS,
  isEditorAllowedInEdition,
  isOpAllowedInEdition,
  opTierKey,
} from '../../src/core/op-tiers.js';
import { gimpAdapter } from '../../src/verbs/adapters/gimp.js';
import { photocraftAdapter } from '../../src/verbs/adapters/photocraft.js';
import { photoshopAdapter } from '../../src/verbs/adapters/photoshop.js';
import { isDirect, type EditorAdapter } from '../../src/verbs/types.js';

/** Every op an editor runs directly, as its OP_TIERS key. */
const directKeys = (a: EditorAdapter): string[] =>
  Object.entries(a.bindings).flatMap(([verb, ops]) =>
    Object.entries(ops ?? {})
      .filter(([, b]) => b !== undefined && isDirect(b))
      .map(([op]) => opTierKey(verb, op, a.editor))
  );
const pcKeys = directKeys(photocraftAdapter);

/** Why each promoted op of these editors would still stay hidden in the community edition. */
const stillHidden = (adapters: EditorAdapter[]): string[] =>
  adapters.flatMap((a) =>
    Object.entries(a.bindings).flatMap(([verb, ops]) =>
      Object.entries(ops ?? {})
        .filter(([op, b]) => {
          const promoted = OP_TIERS[opTierKey(verb, op, a.editor)] === 'community';
          return b !== undefined && isDirect(b) && promoted;
        })
        .filter(([op]) => !isOpAllowedInEdition(verb, op, a.editor, 'community'))
        .map(([op]) =>
          isEditorAllowedInEdition(a.editor, 'community')
            ? `${verb} ${op} in ${a.editor}`
            : `${verb} ${op}: ${a.editor} has no community row in EDITOR_TIERS`
        )
    )
  );

describe('op tiers', () => {
  it('every row names an op an editor binds directly', () => {
    const known = new Set(
      [photoshopAdapter, gimpAdapter, photocraftAdapter].flatMap((a) => directKeys(a))
    );
    const orphans = Object.keys(OP_TIERS).filter((k) => !known.has(k));
    expect(orphans).toEqual([]);
  });

  it('holds the direct Photoshop and GIMP ops at dev but for the ones promoted', () => {
    const open = [photoshopAdapter, gimpAdapter]
      .flatMap((a) => directKeys(a))
      .filter((k) => OP_TIERS[k] !== 'dev');
    expect(open).toEqual(['place_image_cut_out_photoshop']);
  });

  it('a community row is enough for an op to ship, whatever its editor', () => {
    expect(stillHidden([photoshopAdapter, gimpAdapter, photocraftAdapter])).toEqual([]);
  });

  it('names the editor that keeps a promoted op hidden', () => {
    // The op is bound and its row says community; only its editor is unknown.
    const binding = photocraftAdapter.bindings.select!.subject!;
    const elsewhere = {
      ...photocraftAdapter,
      editor: 'no_such_editor',
      bindings: { select: { subject: binding } },
    };
    const row = OP_TIERS as Record<string, string>;
    row.select_subject_no_such_editor = 'community';
    try {
      expect(stillHidden([elsewhere as unknown as EditorAdapter])).toEqual([
        'select subject: no_such_editor has no community row in EDITOR_TIERS',
      ]);
    } finally {
      delete row.select_subject_no_such_editor;
    }
  });

  it('PhotoCraft runs in the community and pro editions', () => {
    expect(EDITOR_TIERS.photocraft).toBe('community');
    expect(isEditorAllowedInEdition('photocraft', 'community')).toBe(true);
    expect(isEditorAllowedInEdition('photocraft', 'pro')).toBe(true);
  });

  it('every PhotoCraft op has a row and runs in the community edition', () => {
    // A new op starts at dev until it is promoted: its row says so, and it is listed below.
    const blocked = pcKeys.filter((k) => OP_TIERS[k] !== 'community' && OP_TIERS[k] !== 'dev');
    expect(blocked).toEqual([]);
    expect(pcKeys.filter((k) => OP_TIERS[k] === 'dev')).toEqual(['replace_sky_replace_photocraft']);
    for (const editor of ['photoshop', 'photocraft']) {
      expect(isOpAllowedInEdition('place_image', 'cut_out', editor, 'community')).toBe(true);
    }
    expect(isOpAllowedInEdition('select', 'subject', 'photocraft', 'community')).toBe(true);
    expect(isOpAllowedInEdition('open_photo', 'default', 'photocraft', 'pro')).toBe(true);
  });

  it('an op with no row fails closed to dev', () => {
    expect(isOpAllowedInEdition('select', 'not_an_op', 'photocraft', 'community')).toBe(false);
    expect(isOpAllowedInEdition('select', 'not_an_op', 'photocraft', 'dev')).toBe(true);
    expect(isOpAllowedInEdition('select', 'subject', 'no_such_editor', 'community')).toBe(false);
  });
});

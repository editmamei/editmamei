/**
 * Nothing an existing user calls vanishes without a word. For every tool a verb in the new form
 * replaces, each value of its op field (op, mode, type, what...) has a home: the verb op of the
 * same name, bound in that tool's editor, or a line in old-values.ts saying where it went or why
 * it was retired. Blend modes are checked the same way, value by value.
 */
import { describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { listsOpFields } from '@editmamei/verbs/define.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { BLEND } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { GIMP_BLEND } from '@editmamei/verbs/families/core/gimp.ts';
import {
  DISCRIMINATOR,
  OLD_FIELDS,
  OLD_VALUES,
  discriminatorOf,
} from '@editmamei/verbs/old-values.ts';
import { TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';
import { familyOverlaps } from '@editmamei/verbs/families/index.ts';
import { oldCall } from '@editmamei/verbs/legacy.ts';
import type { EditorAdapter } from '@editmamei/verbs/types.ts';
import { realSpecs } from './real-specs.ts';

const SPECS = realSpecs();
const ADAPTER: Record<string, EditorAdapter> = {
  ps: photoshopAdapter,
  gimp: gimpAdapter,
  pc: photocraftAdapter,
};
/** Ops the verbs module answers itself, in every editor. */
const MODULE_HANDLED = new Set(['inspect documents', 'status default']);

type Props = Record<string, { enum?: unknown[] }>;
const propsOf = (tool: string) => SPECS.get(tool)?.inputSchema.properties as Props | undefined;

function bound(tool: string, verb: string, op: string): boolean {
  if (MODULE_HANDLED.has(`${verb} ${op}`)) return true;
  const adapter = ADAPTER[tool.split('_')[0]];
  return !!adapter?.bindings[verb]?.[op];
}

const NEW_FORM = CORE_VERBS.filter((v) => listsOpFields(v));
const CASES: [string, string, string, string][] = [];
for (const v of NEW_FORM) {
  for (const tool of v.replaces) {
    const props = propsOf(tool);
    const field = discriminatorOf(tool, props);
    if (!field) continue;
    for (const value of (props?.[field]?.enum ?? []) as string[]) {
      CASES.push([tool, field, value, v.name]);
    }
  }
}

describe('old values', () => {
  it('names the op field of every replaced tool that has more than one enum field', () => {
    for (const v of NEW_FORM) {
      for (const tool of v.replaces) {
        const props = propsOf(tool) ?? {};
        const enums = ['op', 'mode', 'type', 'what', 'method', 'property', 'kind'].filter((k) =>
          Array.isArray(props[k]?.enum)
        );
        if (enums.length > 1) expect(DISCRIMINATOR, tool).toHaveProperty(tool);
      }
    }
  });

  it.each(CASES)('%s %s=%s has a home', (tool, field, value, verbName) => {
    const home = OLD_VALUES[`${tool}.${field}=${value}`];
    if (!home) {
      const verb = NEW_FORM.find((v) => v.name === verbName)!;
      expect(
        verb.ops.some((o) => o.name === value),
        `no op ${value} on ${verbName}: add it, or a line in the family's old-values.ts`
      ).toBe(true);
      expect(bound(tool, verbName, value), `${verbName} ${value} isn't bound for ${tool}`).toBe(
        true
      );
      return;
    }
    if ('verb' in home) {
      const verb = CORE_VERBS.find((v) => v.name === home.verb);
      expect(verb, home.verb).toBeDefined();
      expect(verb!.ops.map((o) => o.name)).toContain(home.op);
      expect(bound(tool, home.verb, home.op), `${home.verb} ${home.op} for ${tool}`).toBe(true);
    } else if ('later' in home) {
      expect(home.note.length).toBeGreaterThan(10);
    } else {
      expect(home.retired.length).toBeGreaterThan(10);
    }
  });

  it('has each ledger line and conversion in one family only', () => {
    expect(familyOverlaps()).toEqual([]);
  });

  it('has no line for a value no tool has', () => {
    const real = new Set(CASES.map(([t, f, v]) => `${t}.${f}=${v}`));
    const replaced = new Set(CORE_VERBS.flatMap((v) => v.replaces));
    for (const key of Object.keys(OLD_VALUES)) {
      if (key.endsWith('.*')) expect(replaced.has(key.slice(0, -2)), key).toBe(true);
      else expect(real.has(key), key).toBe(true);
    }
  });

  it('says why on every whole-tool line', () => {
    for (const [key, home] of Object.entries(OLD_VALUES)) {
      if (!key.endsWith('.*')) continue;
      expect('retired' in home, `${key}: a whole-tool line is retired`).toBe(true);
      expect((home as { retired: string }).retired.length, key).toBeGreaterThan(20);
    }
  });

  it('maps every blend mode Photoshop and GIMP had', () => {
    const ps = (propsOf('ps_set_layer')?.blend_mode?.enum ?? []) as string[];
    expect(ps.length).toBeGreaterThan(20);
    for (const m of ps) expect(Object.values(BLEND), m).toContain(m);
    const groups = (propsOf('ps_group')?.blend_mode?.enum ?? []) as string[];
    for (const m of groups) {
      if (m !== 'PASSTHROUGH') expect(Object.values(BLEND), m).toContain(m);
    }
    const gimp = (propsOf('gimp_layer')?.mode?.enum ?? []) as string[];
    expect(gimp.length).toBeGreaterThan(15);
    for (const m of gimp) expect(Object.values(GIMP_BLEND), m).toContain(m);
  });
});

describe('an old call on the verbs surface', () => {
  it('only says "still runs" for a tool the engine still has', () => {
    const later = [...Object.entries(OLD_VALUES), ...Object.entries(OLD_FIELDS)].filter(
      ([, home]) => 'later' in home
    );
    for (const [key] of later) {
      const tool = key.split('.')[0];
      expect(TOOL_TIERS[tool], key).toBeDefined();
    }
  });

  it('is refused with the same call in verb form when it converts exactly', () => {
    expect(
      oldCall(
        'ps_select',
        { mode: 'rectangle', left: 0, top: 0, right: 10, bottom: 20 },
        propsOf('ps_select')
      )
    ).toMatchObject({
      run: false,
      suggested_call: {
        verb: 'select',
        args: { mode: 'rectangle', region: { x: 0, y: 0, width: 10, height: 20 } },
      },
    });
  });

  it('converts an AI selection by label to named_object', () => {
    expect(
      oldCall('ps_select_object', { label: 'dog', pick: 'largest' }, propsOf('ps_select_object'))
    ).toMatchObject({
      run: false,
      suggested_call: {
        verb: 'select',
        args: { mode: 'named_object', label: 'dog', which: 'largest' },
      },
    });
  });

  it('says why when an old call used a removed model', () => {
    const r = oldCall('ps_select_object', { point: [10, 20] }, propsOf('ps_select_object'));
    expect(r.run).toBe(false);
    expect(r.run === false && r.message).toMatch(/no verb form: .*local mask model/);
    const f = oldCall(
      'ps_select_face_feature',
      { feature: 'eyes' },
      propsOf('ps_select_face_feature')
    );
    expect(f.run === false && f.message).toMatch(/face mesh/);
  });

  it('names the select mode for each region select_by_reference took', () => {
    const props = propsOf('ps_select_by_reference');
    const msg = (target: string) => {
      const r = oldCall('ps_select_by_reference', { target }, props);
      return r.run === false ? r.message : '';
    };
    expect(msg('skin')).toMatch(/select mode=skin_tones/);
    expect(msg('sky')).toMatch(/select mode=sky/);
    expect(msg('shadows')).toMatch(/luminance_range with range=shadows/);
    expect(msg('face')).toMatch(/find_objects kind=faces/);
    expect(msg('face_eyes')).toMatch(/face mesh/);
  });

  it('is refused with the reason when its value was retired', () => {
    const r = oldCall('ps_document', { op: 'activate', id: 3 }, propsOf('ps_document'));
    expect(r).toMatchObject({ run: false });
    expect(r.run === false && r.message).toMatch(/names its document/);
  });
});

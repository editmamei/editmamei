/**
 * text, shape and path in PhotoCraft against a fake PhotoCraft: fonts resolved to family and
 * style, sizes in points, text moved onto `at`, shapes' outline defaults, and paths by name.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(opts: Parameters<typeof fakePhotoCraft>[0] = {}) {
  const fake = fakePhotoCraft({
    layers: [{ name: 'Logo' }, { name: 'Title', kind: 'Type' }, { name: 'Set', children: [] }],
    ...opts,
  });
  setPhotoCraft(fake.backend);
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run({ op, ...args }, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  return { fake, verb, sent };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.message;
    throw e;
  }
  return 'not refused';
}

describe('PhotoCraft text', () => {
  it('resolves the font to family and style, and moves the text onto at', async () => {
    const { verb, sent } = setup();
    await verb('text', 'create', {
      text: 'Sale',
      at: [100, 50],
      font: 'arial bold',
      size_px: 48,
      color: '#ffffff',
    });
    expect(sent('type.create')[0]).toEqual({
      text: 'Sale',
      font: 'Arial',
      fontStyle: 'Bold',
      size: 48,
      color: '#ffffff',
      x: 100,
      y: 98,
    });
    // The fake puts the ink at [10, 10]: the move takes its top-left to at.
    expect(sent('layer.translate')[0]).toMatchObject({ dx: 90, dy: 40 });
  });

  it('takes a PostScript name, and refuses an unknown font or style with the closest', async () => {
    const { verb, sent } = setup();
    await verb('text', 'create', { text: 'A', at: [0, 0], font: 'Arial-BoldMT' });
    expect(sent('type.create')[0]).toMatchObject({ font: 'Arial', fontStyle: 'Bold' });
    expect(await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: 'Ariel' }))).toMatch(
      /No font named "Ariel".*Closest: Arial/
    );
    expect(
      await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: 'Arial Wide' }))
    ).toMatch(/Arial has no "wide" style.*Regular, Bold/);
    expect(sent('type.create')).toHaveLength(1);
  });

  it('takes the named weights of a variable font, and refuses one it does not reach', async () => {
    const { verb, sent } = setup({ fonts: ['Montserrat', 'Playfair Display'] });
    const font = async (name: string) => {
      await verb('text', 'create', { text: 'A', at: [0, 0], font: name });
      const { font: family, fontStyle } = sent('type.create').at(-1)!;
      return [family, fontStyle];
    };
    expect(await font('Montserrat')).toEqual(['Montserrat', undefined]);
    expect(await font('Montserrat Bold')).toEqual(['Montserrat', 'Bold']);
    expect(await font('Montserrat-SemiBold')).toEqual(['Montserrat', 'SemiBold']);
    expect(await font('montserrat demi bold italic')).toEqual(['Montserrat', 'SemiBold Italic']);
    expect(await font('Montserrat Regular Italic')).toEqual(['Montserrat', 'Italic']);
    expect(await font('Montserrat Heavy')).toEqual(['Montserrat', 'Black']);
    expect(await font('Playfair Display Regular')).toEqual(['Playfair Display', 'Regular']);
    const made = sent('type.create').length;
    // Below its lightest weight, and a slant it has no face for.
    for (const name of ['Playfair Display Light', 'Playfair Display Bold Italic']) {
      expect(await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: name }))).toMatch(
        /Its styles: Regular, Medium, SemiBold, Bold, ExtraBold, Black\./
      );
    }
    expect(
      await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: 'Arial Black' }))
    ).toMatch(/Its styles: Regular, Bold\./);
    expect(sent('type.create')).toHaveLength(made);
  });

  it('offers no variable weight where a fixed face of the same slant would be drawn', async () => {
    const { verb, sent } = setup({ fonts: ['Inter'] });
    expect(
      await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: 'Inter Bold' }))
    ).toMatch(/Its styles: Regular, SemiBold, Italic, Thin Italic,/);
    await verb('text', 'create', { text: 'A', at: [0, 0], font: 'Inter Bold Italic' });
    expect(sent('type.create')).toMatchObject([{ font: 'Inter', fontStyle: 'Bold Italic' }]);
  });

  it('takes a variable face by its own listed style beside fixed faces, and no other weight', async () => {
    const { verb, sent } = setup({ fonts: ['Mixed'] });
    for (const name of ['Mixed Thin', 'Mixed-Thin']) {
      await verb('text', 'create', { text: 'A', at: [0, 0], font: name });
      expect(sent('type.create').at(-1)).toMatchObject({ font: 'Mixed', fontStyle: 'Thin' });
    }
    for (const name of ['Mixed Black', 'Mixed-Light']) {
      expect(await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: name }))).toMatch(
        /Its styles: Bold, Regular, Thin\./
      );
    }
  });

  it('takes the PostScript name of a variable weight, in a family of two words too', async () => {
    const { verb, sent } = setup({ fonts: ['Playfair Display', 'Arial', 'Arial Black'] });
    const font = async (name: string) => {
      await verb('text', 'create', { text: 'A', at: [0, 0], font: name });
      const { font: family, fontStyle } = sent('type.create').at(-1)!;
      return [family, fontStyle];
    };
    expect(await font('PlayfairDisplay-Bold')).toEqual(['Playfair Display', 'Bold']);
    expect(await font('PlayfairDisplay-UltraBold')).toEqual(['Playfair Display', 'ExtraBold']);
    // A family named like another one's weight is itself.
    expect(await font('Arial Black')).toEqual(['Arial Black', undefined]);
    expect(
      await refusal(
        verb('text', 'create', { text: 'A', at: [0, 0], font: 'PlayfairDisplay-Light' })
      )
    ).toMatch(/Playfair Display has no "Light" style.*Its styles: Regular, Medium,/);
  });

  it('takes the face a name spells out before another name for the same weight', async () => {
    const { verb, sent } = setup({
      fonts: ['Twin Sans', 'Playfair Display', 'Playfair Display Black'],
    });
    const font = async (name: string) => {
      await verb('text', 'create', { text: 'A', at: [0, 0], font: name });
      const { font: family, fontStyle } = sent('type.create').at(-1)!;
      return [family, fontStyle];
    };
    // The family lists Black first and Heavy after it, as faces of their own.
    for (const style of ['Black', 'Heavy', 'Black Italic', 'Heavy Italic']) {
      const joined = style.replace(' ', '');
      for (const name of [`Twin Sans ${style}`, `Twin Sans ${joined}`, `TwinSans-${joined}`]) {
        expect([name, ...(await font(name))]).toEqual([name, 'Twin Sans', style]);
      }
    }
    expect(await font('Twin Sans Heavy Oblique')).toEqual(['Twin Sans', 'Heavy Italic']);
    // A face that has the PostScript name itself wins over a variable weight spelled the same.
    expect(await font('PlayfairDisplay-Black')).toEqual(['Playfair Display Black', 'Regular']);
    expect(await font('PlayfairDisplay-Bold')).toEqual(['Playfair Display', 'Bold']);
  });

  it('offers no weight for axes it can’t read, or past either end of one, and none twice', async () => {
    const { verb } = setup({ fonts: ['Odd Axes', 'Narrow Range'] });
    const styles = async (family: string) =>
      /Its styles: (.*)\.$/.exec(
        await refusal(verb('text', 'create', { text: 'A', at: [0, 0], font: `${family} Nothing` }))
      )?.[1];
    expect(await styles('Odd Axes')).toBe('Regular, Semi Bold, Italic');
    expect(await styles('Narrow Range')).toBe('Demi Bold, Light, Regular, Medium, Bold');
    expect(
      await refusal(
        verb('text', 'create', { text: 'A', at: [0, 0], font: 'Odd Axes Ultra Condensed' })
      )
    ).toMatch(/has no "ultra condensed" style/);
  });

  it('puts a box at at, down to the canvas bottom without a height', async () => {
    const { verb, sent } = setup();
    await verb('text', 'create', { text: 'Words', at: [10, 20], box: { width: 60 } });
    expect(sent('type.create')[0]).toMatchObject({ box: [10, 20, 60, 60] });
    expect(sent('layer.translate')).toEqual([]);
  });

  it('set changes words and style on a text layer only', async () => {
    const { verb, sent } = setup();
    await verb('text', 'set', { layer: 'Title', text: 'New', color: '#ff0000', size_px: 30 });
    expect(sent('type.edit')[0]).toMatchObject({ text: 'New' });
    expect(sent('type.setStyle')[0]).toMatchObject({ color: '#ff0000', size: 30 });
    expect(await refusal(verb('text', 'set', { layer: 'Logo', text: 'x' }))).toMatch(
      /not a text layer/
    );
  });

  it('warps with PhotoCraft’s style names', async () => {
    const { verb, sent } = setup();
    await verb('text', 'set', { layer: 'Title', warp: { style: 'arc_lower', bend: -20 } });
    expect(sent('type.warpText')[0]).toMatchObject({ style: 'arcLower', bend: -20 });
  });
});

describe('PhotoCraft shape', () => {
  it('rounds a rectangle’s corners and gives an outline 2 px when only its color is set', async () => {
    const { verb, sent } = setup();
    await verb('shape', 'rectangle', {
      region: { x: 1, y: 2, width: 30, height: 40 },
      fill: '#112233',
      corner_radius_px: 6,
      stroke: '#ffffff',
    });
    expect(sent('shape.create')[0]).toEqual({
      kind: 'roundedRect',
      rect: [1, 2, 30, 40],
      radii: 6,
      fill: '#112233',
      stroke: { width: 2, color: '#ffffff' },
    });
  });

  it('draws a line 4 px in the stroke color, into a group', async () => {
    const { verb, sent, fake } = setup();
    await verb('shape', 'line', {
      points: [
        [0, 0],
        [50, 0],
      ],
      stroke: '#ff0000',
      group: 'Set',
    });
    expect(sent('shape.create')[0]).toEqual({
      kind: 'line',
      from: [0, 0],
      to: [50, 0],
      weight: 4,
      fill: '#ff0000',
    });
    expect(fake.state.layers.find((l) => l.name === 'Set')!.children).toHaveLength(1);
  });
});

describe('PhotoCraft path', () => {
  it('creates a path with smooth knots where both handles are given', async () => {
    const { verb, sent } = setup();
    await verb('path', 'create', {
      name: 'Arc',
      points: [
        [0, 0],
        [10, 10],
      ],
      handles: [{}, { in: [5, 10], out: [15, 10] }],
      closed: true,
    });
    expect(sent('path.set')[0]).toEqual({
      name: 'Arc',
      path: {
        subpaths: [
          {
            closed: true,
            knots: [[0, 0], { anchor: [10, 10], in: [5, 10], out: [15, 10], smooth: true }],
          },
        ],
      },
    });
  });

  it('traces the selection and saves it under its name; refuses with nothing selected', async () => {
    const { verb, sent, fake } = setup({ hasSelection: true });
    await verb('path', 'from_selection', { name: 'Edge', tolerance_px: 1 });
    expect(sent('path.rename')[0]).toEqual({ name: 'work', to: 'Edge' });
    expect(fake.state.paths).toEqual(['Edge']);
    fake.state.hasSelection = false;
    expect(await refusal(verb('path', 'from_selection', {}))).toMatch(/Nothing is selected/);
  });

  it('strokes on a new layer above, or in place on a pixel layer', async () => {
    const { verb, sent, fake } = setup({ paths: ['Arc'] });
    const r = await verb('path', 'stroke', { path: 'Arc', layer: 'Logo', size_px: 6 });
    const made = fake.state.layers.find((l) => l.name === 'Stroke Arc')!;
    expect(sent('path.stroke')[0]).toMatchObject({ name: 'Arc', layer: made.id, size: 6 });
    expect(r.structuredContent).toEqual({ layer: 'Stroke Arc' });
    await verb('path', 'fill', { path: 'Arc', layer: 'Logo', in_place: true, color: '#00ff00' });
    const logo = fake.state.layers.find((l) => l.name === 'Logo')!;
    expect(sent('path.fill')[0]).toMatchObject({ layer: logo.id, color: '#00ff00' });
    expect(
      await refusal(verb('path', 'fill', { path: 'Arc', layer: 'Title', in_place: true }))
    ).toMatch(/not a pixel layer/);
  });

  it('refuses an unknown path, or the work path when there is none', async () => {
    const { verb } = setup({ paths: ['Arc'] });
    expect(await refusal(verb('path', 'delete', { path: 'Nope' }))).toMatch(
      /No path named "Nope"\. Paths: Arc/
    );
    expect(await refusal(verb('path', 'to_selection', {}))).toMatch(/no work path/);
  });
});

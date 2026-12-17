/**
 * targetLayer selects a named layer without showing it. A hidden layer is shown for the op
 * (Photoshop refuses many edits on a hidden layer) and hidden again, by id, after it.
 */
import { describe, expect, it } from 'vitest';
import {
  hideLayerScript,
  showHiddenActiveLayer,
  targetLayer,
} from '@editmamei/verbs/adapters/photoshop-lib.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

function fakeCtx(visible: boolean, withDefer = true) {
  const scripts: string[] = [];
  const deferred: Array<() => Promise<void>> = [];
  const ctx: BindContext = {
    invoke: async (tool) => ({
      content: [{ type: 'text', text: tool }],
      structuredContent: { selected: true, visible },
    }),
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      return { layer: 41, name: 'Sky', doc: 7 };
    },
    ...(withDefer ? { defer: (step: () => Promise<void>) => void deferred.push(step) } : {}),
  };
  return { ctx, scripts, deferred };
}

describe('targetLayer', () => {
  it('shows a hidden layer for the op and hides it again by id afterwards', async () => {
    const { ctx, scripts, deferred } = fakeCtx(false);
    await targetLayer(ctx, { layer: 'Sky' });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('__l.visible=true');
    expect(scripts[0]!.indexOf("typeof __l.id!=='number'")).toBeGreaterThanOrEqual(0);
    expect(scripts[0]!.indexOf("typeof __l.id!=='number'")).toBeLessThan(
      scripts[0]!.indexOf('__l.visible=true')
    );
    expect(deferred).toHaveLength(1);
    await deferred[0]!();
    expect(scripts[1]).toBe(hideLayerScript(41, 7, 'Sky'));
    expect(scripts[1]).toContain("charIDToTypeID('Hd  ')");
  });

  it('falls back to a same-named active layer only, with the name as a quoted literal', () => {
    const s = hideLayerScript(41, 7, 'It\'s "Sky"');
    expect(s).toContain('!=="It\'s \\"Sky\\""');
    expect(s).toContain('return {hidden:false}');
  });

  it('leaves a visible layer alone', async () => {
    const { ctx, scripts, deferred } = fakeCtx(true);
    await targetLayer(ctx, { layer: 'Sky' });
    expect(scripts).toHaveLength(0);
    expect(deferred).toHaveLength(0);
  });

  it('does not show a hidden layer it could not hide again', async () => {
    const { ctx, scripts } = fakeCtx(false, false);
    await targetLayer(ctx, { layer: 'Sky' });
    expect(scripts).toHaveLength(0);
  });

  it('does nothing when the call names no layer', async () => {
    const { ctx, scripts } = fakeCtx(false);
    await targetLayer(ctx, {});
    expect(scripts).toHaveLength(0);
  });
});

describe('showHiddenActiveLayer', () => {
  /** A context whose show script answers `answer`: ids for a layer it showed, {} for one already shown. */
  function activeCtx(answer: Record<string, unknown>, withDefer = true) {
    const base = fakeCtx(true, withDefer);
    base.ctx.executeScript = async (body) => {
      base.scripts.push(body);
      return answer;
    };
    return base;
  }

  it('shows a hidden active layer for the op and hides it again by id afterwards', async () => {
    const { ctx, scripts, deferred } = activeCtx({ layer: 41, name: 'Sky', doc: 7 });
    await showHiddenActiveLayer(ctx, {});
    expect(scripts).toHaveLength(1);
    const s = scripts[0]!;
    expect(s).toContain('__l.visible=true');
    // Only a layer that is hidden is touched, and one that cannot be hidden again is left alone.
    expect(s.indexOf('if(__l.visible||')).toBeGreaterThanOrEqual(0);
    expect(s.indexOf('if(__l.visible||')).toBeLessThan(s.indexOf('__l.visible=true'));
    expect(s).toContain("typeof __l.id!=='number'||typeof __d.id!=='number')return {}");
    expect(deferred).toHaveLength(1);
    await deferred[0]!();
    expect(scripts[1]).toBe(hideLayerScript(41, 7, 'Sky'));
  });

  it('leaves a layer that is already shown shown, and hides nothing after', async () => {
    const { ctx, scripts, deferred } = activeCtx({});
    await showHiddenActiveLayer(ctx, {});
    expect(scripts).toHaveLength(1);
    expect(deferred).toHaveLength(0);
  });

  it('leaves a named layer to targetLayer', async () => {
    const { ctx, scripts, deferred } = activeCtx({ layer: 41, name: 'Sky', doc: 7 });
    await showHiddenActiveLayer(ctx, { layer: 'Sky' });
    expect(scripts).toHaveLength(0);
    expect(deferred).toHaveLength(0);
  });

  it('shows nothing it could not hide again', async () => {
    const { ctx, scripts } = activeCtx({ layer: 41, name: 'Sky', doc: 7 }, false);
    await showHiddenActiveLayer(ctx, {});
    expect(scripts).toHaveLength(0);
  });
});

/**
 * Pins what `src/core/tool-activity.ts` may export. The CE build's Pro-name scans exempt that
 * file wholesale (it is a tool inventory, like tool-tiers.ts), so without this pin it could
 * quietly become a place to park any Pro name a CE file wanted to reference.
 */
import { describe, it, expect } from 'vitest';
import * as activity from '../../src/core/tool-activity.js';
import { TOOL_TIERS } from '../../src/core/tool-tiers.js';

describe('core/tool-activity exports', () => {
  it('exports exactly the activity sets, the tracked tool names and the items helper', () => {
    expect(Object.keys(activity).sort()).toEqual([
      'CAMERA_RAW_TOOL',
      'KEPT_WORK_TOOLS',
      'MAX_CALL_ITEMS',
      'MUTATING_TOOLS',
      'PHOTOCRAFT_EDIT_VERBS',
      'RAW_DEVELOP_TOOL',
      'READ_ONLY_TOOLS',
      'RECIPE_TOOLS',
      'SCRIPT_TOOL',
      'VERB_SCRIPT_TOOL',
      'callWork',
      'itemsFromResult',
    ]);
  });

  it('names only registered tools', () => {
    const names = [
      ...activity.READ_ONLY_TOOLS,
      ...activity.KEPT_WORK_TOOLS,
      ...activity.MUTATING_TOOLS,
      ...activity.RECIPE_TOOLS,
      ...activity.PHOTOCRAFT_EDIT_VERBS,
      activity.RAW_DEVELOP_TOOL,
      activity.CAMERA_RAW_TOOL,
    ];
    const unknown = names.filter((n) => !(n in TOOL_TIERS));
    expect(unknown).toEqual([]);
  });

  it('pins RECIPE_TOOLS membership (mirrored by the telemetry service)', () => {
    expect([...activity.RECIPE_TOOLS].sort()).toEqual([
      'gimp_batch',
      'ps_batch',
      'ps_play_action',
      'ps_sequence',
    ]);
  });

  it('every recipe tool is also classified as read-only or mutating', () => {
    for (const tool of activity.RECIPE_TOOLS) {
      expect(activity.READ_ONLY_TOOLS.has(tool) || activity.MUTATING_TOOLS.has(tool)).toBe(true);
    }
  });

  it('the tracked tools are the raw-develop pair the server keys its advisory on', () => {
    expect(activity.RAW_DEVELOP_TOOL).toBe('ps_develop_raw');
    expect(activity.CAMERA_RAW_TOOL).toBe('ps_apply_camera_raw');
    expect(activity.MUTATING_TOOLS.has(activity.RAW_DEVELOP_TOOL)).toBe(true);
    expect(activity.MUTATING_TOOLS.has(activity.CAMERA_RAW_TOOL)).toBe(true);
  });

  it("a verb's script-only edit is sent under a ps_ name that counts as an edit", () => {
    // The aggregation service stores ps_ names as sent, counts any name outside its read-only list
    // as an edit, and gives ps_ names the Photoshop editor bit.
    expect(activity.VERB_SCRIPT_TOOL).toBe('ps_verb_script');
    expect(activity.READ_ONLY_TOOLS.has(activity.VERB_SCRIPT_TOOL)).toBe(false);
    expect(activity.KEPT_WORK_TOOLS.has(activity.VERB_SCRIPT_TOOL)).toBe(false);
  });
});

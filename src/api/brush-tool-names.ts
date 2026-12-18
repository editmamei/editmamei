/**
 * Brush tool-name configuration — kept OUT of the sealed snippet tree
 * (`src/api/extendscript/*`) because it's shipped config, not snippet IP:
 * `brush-tools.ts` needs `SUPPORTED_BRUSH_TOOLS` for its input-schema enum,
 * and the Go core carries its own copy of the ToolType mapping. Lives here
 * so the Go-sidecar seal can exclude the extendscript category files from the
 * shipped bundle without dropping this map.
 *
 * Maps the schema's lowercase-snake tool names to the ExtendScript
 * `ToolType.<UPPERCASE>` constant name: the 16 constants PS 27.x accepted in
 * live testing. A stroke selects its tool by name instead (go-core/brushes.go),
 * and one of the 16 has no name a script can select: see UNSCRIPTABLE_BRUSH_TOOLS.
 */
export const TOOL_NAMES: Record<string, string> = {
  // Headline retouch surface (7).
  healing_brush: 'HEALINGBRUSH',
  clone_stamp: 'CLONESTAMP',
  burn: 'BURN',
  dodge: 'DODGE',
  blur: 'BLUR',
  sharpen: 'SHARPEN',
  smudge: 'SMUDGE',
  // Bonus paint/erase/special surface (9).
  brush: 'BRUSH',
  pencil: 'PENCIL',
  eraser: 'ERASER',
  pattern_stamp: 'PATTERNSTAMP',
  art_history_brush: 'ARTHISTORYBRUSH',
  history_brush: 'HISTORYBRUSH',
  color_replacement: 'COLORREPLACEMENTTOOL',
  background_eraser: 'BACKGROUNDERASER',
  sponge: 'SPONGE',
};

export const SUPPORTED_BRUSH_TOOLS = Object.keys(TOOL_NAMES);

/**
 * Tools that stay in the schema enum (so a call gets a clear refusal instead of
 * an enum error) but that a script cannot select, so a stroke can only fail.
 * Mirrors `unscriptableBrushTools` in go-core/brushes.go, which refuses too
 * and lists the names tried; tests/spec/brush-tool-names.test.ts pins the two.
 * On Photoshop 28.0.1 (Windows 11) every candidate Color Replacement name was
 * refused both by app.currentTool and by an Action Manager select.
 */
export const UNSCRIPTABLE_BRUSH_TOOLS: Record<string, string> = {
  color_replacement:
    'Photoshop refuses every tool name tried for the Color Replacement tool, ' +
    "so a script can't select it. To recolor an area, select it by color, then add a " +
    'hue/saturation adjustment layer.',
};

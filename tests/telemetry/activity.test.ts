import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { ALL_VERB_NAMES } from '@editmamei/verbs/catalog.ts';
import {
  READ_ONLY_TOOLS,
  KEPT_WORK_TOOLS,
  PHOTOCRAFT_EDIT_VERBS,
  callWork,
  MUTATING_TOOLS,
  MAX_CALL_ITEMS,
  itemsFromResult,
  mapClientName,
  CLIENTS,
  parseMajor,
  boundMajor,
  nodeMajor,
  archToken,
  osMajor,
  verbCallFacts,
  nestedVia,
  refusedFields,
  MAX_REFUSED_FIELDS,
  failedCallClass,
} from '@editmamei/telemetry/activity.ts';
import { TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

describe('itemsFromResult', () => {
  const steps = (...list: [string, boolean][]) => ({
    structuredContent: { steps: list.map(([tool, ok]) => ({ tool, ok })) },
  });

  it('reads files_processed from a batch result', () => {
    expect(itemsFromResult('ps_batch', { structuredContent: { files_processed: 40 } })).toBe(40);
    expect(itemsFromResult('gimp_batch', { structuredContent: { files_processed: 12 } })).toBe(12);
  });

  it('omits a batch that processed nothing, and a batch preview', () => {
    expect(itemsFromResult('ps_batch', { structuredContent: { files_processed: 0 } })).toBe(
      undefined
    );
    expect(itemsFromResult('ps_batch', { structuredContent: { op: 'preview' } })).toBe(undefined);
  });

  it('caps at the server ceiling', () => {
    expect(itemsFromResult('ps_batch', { structuredContent: { files_processed: 20_000 } })).toBe(
      MAX_CALL_ITEMS
    );
  });

  it('counts the documents a sequence opened', () => {
    expect(
      itemsFromResult(
        'ps_sequence',
        steps(
          ['ps_open_document', true],
          ['ps_add_adjustment_layer', true],
          ['ps_open_document', true],
          ['ps_open_document', false]
        )
      )
    ).toBe(2);
  });

  it('counts the other steps that bring in a document', () => {
    expect(
      itemsFromResult(
        'ps_sequence',
        steps(
          ['ps_develop_raw', true],
          ['ps_create_document', true],
          ['gimp_open_document', true],
          ['gimp_create_document', true]
        )
      )
    ).toBe(4);
  });

  it('reads a sequence that opened nothing as one document', () => {
    expect(itemsFromResult('ps_sequence', steps(['ps_add_adjustment_layer', true]))).toBe(1);
  });

  it('omits a sequence where no step worked', () => {
    expect(itemsFromResult('ps_sequence', steps(['ps_inspect', false]))).toBe(undefined);
  });

  it('omits a failed call, whatever its result says', () => {
    expect(
      itemsFromResult('ps_batch', { isError: true, structuredContent: { files_processed: 4 } })
    ).toBe(undefined);
  });

  it('sends nothing for any other tool, including ps_export', () => {
    const shaped = { structuredContent: { files_processed: 4, steps: [{ ok: true }] } };
    expect(itemsFromResult('ps_export', shaped)).toBe(undefined);
  });

  it('survives a result with the wrong shape', () => {
    expect(itemsFromResult('ps_batch', undefined)).toBe(undefined);
    expect(itemsFromResult('ps_batch', { structuredContent: { files_processed: '4' } })).toBe(
      undefined
    );
    expect(itemsFromResult('ps_batch', { structuredContent: { files_processed: 1.5 } })).toBe(
      undefined
    );
    expect(itemsFromResult('ps_sequence', { structuredContent: { steps: 'x' } })).toBe(undefined);
    expect(itemsFromResult('ps_sequence', { structuredContent: { steps: [null] } })).toBe(
      undefined
    );
  });
});

const VERBS = new Set(ALL_VERB_NAMES);

describe('READ_ONLY_TOOLS / KEPT_WORK_TOOLS', () => {
  it('is a fixed, disjoint pair of sets', () => {
    expect(READ_ONLY_TOOLS.has('ps_ping')).toBe(true);
    expect(READ_ONLY_TOOLS.has('ps_export')).toBe(false);
    expect(KEPT_WORK_TOOLS.has('ps_export')).toBe(true);
    expect(KEPT_WORK_TOOLS.has('ps_save_psd')).toBe(true);
    for (const tool of KEPT_WORK_TOOLS) expect(READ_ONLY_TOOLS.has(tool)).toBe(false);
  });

  it('does not classify an ordinary editing tool as either', () => {
    expect(READ_ONLY_TOOLS.has('ps_add_adjustment_layer')).toBe(false);
    expect(KEPT_WORK_TOOLS.has('ps_add_adjustment_layer')).toBe(false);
  });

  it('classifies ps_document and ps_resolve_placement as read-only', () => {
    // ps_document: only op=list/activate exist (a closed enum — see document-tools.ts's
    // DOCUMENT_OPS) and neither touches pixels. ps_resolve_placement
    // is a pure read/check, never a document mutation.
    for (const tool of ['ps_document', 'ps_resolve_placement']) {
      expect(READ_ONLY_TOOLS.has(tool)).toBe(true);
      expect(KEPT_WORK_TOOLS.has(tool)).toBe(false);
    }
  });

  it('has exactly 41 entries', () => {
    // A size pin is deliberately brittle: it forces anyone adding an entry to
    // state why that tool does not count as an edit. list_folder lists a folder's
    // names and touches no document.
    expect([...READ_ONLY_TOOLS].filter((t) => !VERBS.has(t)).length).toBe(41);
  });

  it('counts every Engine 2 verb as a wrapper: its inner tool calls are what count', () => {
    for (const verb of ALL_VERB_NAMES) expect(READ_ONLY_TOOLS.has(verb)).toBe(true);
  });
});

describe('MUTATING_TOOLS', () => {
  it('classifies every ps_select* variant, plus modify/save-load-channel and layer masks, as mutating (selection is document state)', () => {
    for (const tool of [
      'ps_select',
      'ps_select_subject',
      'ps_select_sky',
      'ps_select_subject_instance',
      'ps_select_object',
      'ps_select_by_reference',
      'ps_select_face_feature',
      'ps_select_layer',
      'ps_modify_selection',
      'ps_selection_channel',
      'ps_layer_mask',
    ]) {
      expect(MUTATING_TOOLS.has(tool)).toBe(true);
      expect(READ_ONLY_TOOLS.has(tool)).toBe(false);
    }
  });

  it('classifies guides and shapes as mutating', () => {
    expect(MUTATING_TOOLS.has('ps_guides')).toBe(true);
    expect(MUTATING_TOOLS.has('ps_shape')).toBe(true);
  });
});

// Exhaustiveness guard. Reads every tool name registered in tool-tiers.ts (the actual
// source of truth for what tools exist, all tiers) and asserts each falls into EXACTLY one of
// the three classification sets — so a newly added tool that nobody classified here fails
// this suite instead of silently defaulting to "edit" with no test noticing either way.
describe('classification exhaustiveness against tool-tiers.ts', () => {
  const allToolNames = Object.keys(TOOL_TIERS);

  it('every tool in TOOL_TIERS is classified in exactly one of READ_ONLY_TOOLS / KEPT_WORK_TOOLS / MUTATING_TOOLS', () => {
    const unclassified: string[] = [];
    const overlapping: string[] = [];
    for (const name of allToolNames) {
      const memberships = [
        READ_ONLY_TOOLS.has(name),
        KEPT_WORK_TOOLS.has(name),
        MUTATING_TOOLS.has(name),
      ].filter(Boolean).length;
      if (memberships === 0) unclassified.push(name);
      if (memberships > 1) overlapping.push(name);
    }
    expect(unclassified, `unclassified tool(s): ${unclassified.join(', ')}`).toEqual([]);
    expect(overlapping, `tool(s) in more than one set: ${overlapping.join(', ')}`).toEqual([]);
  });

  it('has no entries in the three sets for a tool name that no longer exists in TOOL_TIERS', () => {
    // The reverse direction — a stale classification entry for a removed tool wouldn't be
    // caught by the loop above (which only walks TOOL_TIERS forward), so check it explicitly.
    const known = new Set(allToolNames);
    const stale = [...READ_ONLY_TOOLS, ...KEPT_WORK_TOOLS, ...MUTATING_TOOLS].filter(
      (name) => !known.has(name)
    );
    expect(stale, `classified but not in tool-tiers.ts: ${stale.join(', ')}`).toEqual([]);
  });

  it('accounts for every registered tool with no gaps (sanity total)', () => {
    expect(READ_ONLY_TOOLS.size + KEPT_WORK_TOOLS.size + MUTATING_TOOLS.size).toBe(
      allToolNames.length
    );
  });
});

describe('classification mirror', () => {
  // The aggregation service classifies each arriving event's tool name against its own copy
  // of these two sets, and its rollups are only comparable to this client's counters while
  // both copies agree. Nothing across that boundary can be imported here, so the membership
  // is pinned literally: changing either set fails this test, and the fix is to update the
  // service in the same breath — not to re-bless the list. MUTATING_TOOLS is deliberately
  // not pinned; it is the fail-open default on both sides, so a new tool lands in it
  // automatically and the two stay in step without an edit.
  // The Engine 2 verbs are left out of this pin: they are dev-only and unseen by the service
  // until the 2.0 cut, when the service reads the generated export instead of a hand copy.
  // The telemetry service stores these by name (its src/verb-tools.ts) and folds any other
  // unprefixed name into 'other'. Update its list, and its matching pin, when this fails.
  it('pins the verb names (update the aggregation service when this fails)', () => {
    expect([...ALL_VERB_NAMES].sort()).toEqual([
      'actions',
      'add_adjustment',
      'add_effect',
      'apply_image',
      'apply_look',
      'bake',
      'batch',
      'canvas_size',
      'check_job',
      'check_listing',
      'close_photo',
      'compare',
      'convert_mode',
      'crop',
      'crop_for_platform',
      'develop',
      'edit_set',
      'export_photo',
      'fill',
      'find_objects',
      'get_histogram',
      'guides',
      'history',
      'inspect',
      'layer',
      'layer_mask',
      'layer_style',
      'make',
      'manage_filters',
      'mark_up',
      'match_layer',
      'modify_selection',
      'my_looks',
      'my_mindset',
      'my_photos',
      'new_canvas',
      'open_photo',
      'paint',
      'path',
      'place_image',
      'plan_edit',
      'preview',
      'product_shot',
      'read_scene',
      'recolor',
      'relight',
      'remove_object',
      'replace_sky',
      'request_upload',
      'resize',
      'retouch',
      'run_steps',
      'saved_selection',
      'select',
      'selection_preview',
      'shape',
      'share_edit',
      'smart_object',
      'status',
      'text',
      'tool_guide',
      'transform_image',
      'transform_layer',
      'warp_layer',
    ]);
  });

  it('pins READ_ONLY_TOOLS membership (update the aggregation service when this fails)', () => {
    expect([...READ_ONLY_TOOLS].filter((t) => !VERBS.has(t)).sort()).toEqual([
      'gimp_batch',
      'gimp_compare',
      'gimp_edit_photo_set',
      'gimp_get_histogram',
      'gimp_get_preview',
      'gimp_get_selection_preview',
      'gimp_inspect',
      'gimp_look',
      'gimp_my_mindset',
      'gimp_overview',
      'gimp_ping',
      'gimp_plan_edit',
      'gimp_preset_look',
      'list_folder',
      'ps_batch',
      'ps_compare_regions',
      'ps_detect',
      'ps_detect_landmarks',
      'ps_document',
      'ps_edit_photo_set',
      'ps_get_histogram',
      'ps_get_layer_bounds_diff',
      'ps_get_preview',
      'ps_get_selection_preview',
      'ps_inspect',
      'ps_list_actions',
      'ps_list_capabilities',
      'ps_my_mindset',
      'ps_overview',
      'ps_ping',
      'ps_plan_edit',
      'ps_read_scene',
      'ps_resolve_placement',
      'ps_sequence',
      'ps_template_create_evidence',
      'ps_template_delete',
      'ps_template_list',
      'ps_template_recall',
      'ps_template_save',
      'ps_template_verify',
      'report_problem',
    ]);
  });

  it('pins PHOTOCRAFT_EDIT_VERBS membership (update the aggregation service when this fails)', () => {
    expect([...PHOTOCRAFT_EDIT_VERBS].sort()).toEqual([
      'actions',
      'add_adjustment',
      'add_effect',
      'apply_image',
      'bake',
      'canvas_size',
      'close_photo',
      'convert_mode',
      'crop',
      'develop',
      'export_photo',
      'fill',
      'guides',
      'history',
      'layer',
      'layer_mask',
      'layer_style',
      'manage_filters',
      'match_layer',
      'modify_selection',
      'new_canvas',
      'open_photo',
      'paint',
      'path',
      'place_image',
      'relight',
      'replace_sky',
      'resize',
      'retouch',
      'saved_selection',
      'select',
      'shape',
      'smart_object',
      'text',
      'transform_image',
      'transform_layer',
      'warp_layer',
    ]);
  });

  it('pins KEPT_WORK_TOOLS membership (update the aggregation service when this fails)', () => {
    expect([...KEPT_WORK_TOOLS].sort()).toEqual([
      'gimp_export',
      'gimp_save_xcf',
      'ps_export',
      'ps_save_psd',
    ]);
  });
});

describe('mapClientName', () => {
  it('maps the real Claude Desktop name ("claude-ai")', () => {
    expect(mapClientName('claude-ai')).toBe('claude_desktop');
  });

  it('maps the real Claude Code name ("claude-code")', () => {
    expect(mapClientName('claude-code')).toBe('claude_code');
  });

  it('recognizes claude-code variants ahead of the generic claude fallback', () => {
    expect(mapClientName('Claude-Code')).toBe('claude_code');
    expect(mapClientName('claude_code')).toBe('claude_code');
    expect(mapClientName('claudecode')).toBe('claude_code');
  });

  it("maps the Editmamei Desktop app's own chat", () => {
    expect(mapClientName('editmamei-desktop')).toBe('editmamei_desktop');
    expect(mapClientName('Editmamei_Desktop')).toBe('editmamei_desktop');
  });

  it('falls back generic claude names to claude_desktop', () => {
    expect(mapClientName('Claude Desktop')).toBe('claude_desktop');
    expect(mapClientName('CLAUDE')).toBe('claude_desktop');
  });

  it('recognizes cursor, windsurf, and vscode variants', () => {
    expect(mapClientName('Cursor')).toBe('cursor');
    expect(mapClientName('Windsurf')).toBe('windsurf');
    expect(mapClientName('vscode')).toBe('vscode');
    expect(mapClientName('Visual Studio Code')).toBe('vscode');
    expect(mapClientName('code-oss')).toBe('vscode');
  });

  // The names clients send in `initialize`, from their source or captured handshakes (2026-11-10).
  it.each([
    ['claude-ai', 'claude_desktop'],
    ['claude-code', 'claude_code'],
    ['cursor-vscode', 'cursor'],
    ['Visual Studio Code', 'vscode'],
    ['Visual-Studio-Code', 'vscode'],
    ['Windsurf', 'windsurf'],
    ['windsurf-client', 'windsurf'],
    ['codex-mcp-client', 'codex'],
    ['Codex', 'codex'],
    ['gemini-cli-mcp-client', 'gemini_cli'],
    ['Cline', 'cline'],
    ['@cline/core', 'cline'],
    ['Roo-Code', 'roo_code'],
    ['Kilo-Code', 'kilo_code'],
    ['Zed', 'zed'],
    ['JetBrains-IU-copilot-intellij', 'jetbrains'],
    ['JetBrains-JBC-copilot-intellij', 'jetbrains'],
    ['Xcode-copilot-xcode', 'xcode_copilot'],
    ['github-copilot-developer', 'copilot_cli'],
    ['goose', 'goose'],
    ['opencode', 'opencode'],
    ['crush', 'crush'],
    ['amp-mcp-client', 'amp'],
    ['factory-cli', 'factory'],
    ['Q-DEV-CLI', 'amazon_q'],
    ['continue-cli-client', 'continue'],
    ['antigravity-client', 'antigravity'],
    ['Cherry Studio', 'cherry_studio'],
    ['com.raycast.macos', 'raycast'],
    ['@librechat/api-client', 'librechat'],
    ['Jan-Streamable-Client', 'jan'],
    ['lobehub-mcp-client', 'lobehub'],
    ['ChatGPT', 'chatgpt'],
  ])('maps %s to %s', (name, client) => {
    expect(mapClientName(name)).toBe(client);
  });

  it('maps the clients whose exact name is unverified by their own name', () => {
    expect(mapClientName('Kiro')).toBe('kiro');
    expect(mapClientName('Warp')).toBe('warp');
    expect(mapClientName('LM Studio')).toBe('lm_studio');
    expect(mapClientName('lmstudio-mcp')).toBe('lm_studio');
    expect(mapClientName('Visual Studio')).toBe('visual_studio');
    expect(mapClientName('Junie')).toBe('jetbrains');
  });

  it('keeps names that contain another client inside the right one', () => {
    expect(mapClientName('claude-code')).toBe('claude_code');
    expect(mapClientName('cursor-vscode')).toBe('cursor');
    expect(mapClientName('roo-cline')).toBe('roo_code');
    expect(mapClientName('Kilo-Code')).toBe('kilo_code');
    expect(mapClientName('opencode')).toBe('opencode');
    expect(mapClientName('Xcode-copilot-xcode')).toBe('xcode_copilot');
    expect(mapClientName('JetBrains-JBC-copilot-intellij')).toBe('jetbrains');
  });

  it('matches short names as whole words only', () => {
    expect(mapClientName('blazed-client')).toBe('other');
    expect(mapClientName('mongoose-mcp')).toBe('other');
    expect(mapClientName('example-client')).toBe('other');
    expect(mapClientName('janitor')).toBe('other');
    expect(mapClientName('warpspeed')).toBe('other');
    expect(mapClientName('my-factory-client')).toBe('other');
    expect(mapClientName('copilot-client-kit')).toBe('other');
    expect(mapClientName('stamp-tool')).toBe('other');
  });

  it("never matches on a bare 'code' or 'cli'", () => {
    expect(mapClientName('code')).toBe('other');
    expect(mapClientName('mcp-cli')).toBe('other');
    expect(mapClientName('editmamei-live-smoke')).toBe('other');
  });

  it('maps other spellings of VS Code to vscode, not Visual Studio', () => {
    expect(mapClientName('visualstudiocode')).toBe('vscode');
    expect(mapClientName('visual_studio_code')).toBe('vscode');
    expect(mapClientName('VS Code')).toBe('vscode');
    expect(mapClientName('devs coder')).toBe('other');
  });

  // The telemetry Worker accepts exactly this list (its CLIENTS), and a value it doesn't know fails
  // the whole batch. Change both together, and deploy the Worker before a release sends the value.
  it('pins the client list the telemetry Worker accepts', () => {
    expect([...CLIENTS]).toEqual([
      'claude_desktop',
      'claude_code',
      'cursor',
      'windsurf',
      'vscode',
      'visual_studio',
      'jetbrains',
      'xcode_copilot',
      'copilot_cli',
      'codex',
      'gemini_cli',
      'cline',
      'roo_code',
      'kilo_code',
      'continue',
      'zed',
      'goose',
      'opencode',
      'crush',
      'amp',
      'factory',
      'amazon_q',
      'kiro',
      'antigravity',
      'warp',
      'lm_studio',
      'cherry_studio',
      'raycast',
      'librechat',
      'jan',
      'lobehub',
      'chatgpt',
      'editmamei_desktop',
      'other',
    ]);
  });

  it('only ever returns a value on the fixed list', () => {
    expect(new Set(CLIENTS).size).toBe(CLIENTS.length);
    for (const name of ['', 'x', 'claude', 'Cursor', 'Zed', 'goose', 'unknown-app']) {
      expect(CLIENTS).toContain(mapClientName(name));
    }
  });

  it('falls back to other for an unrecognized or missing name', () => {
    expect(mapClientName('some-other-client')).toBe('other');
    expect(mapClientName(undefined)).toBe('other');
  });
});

describe('parseMajor', () => {
  it('reads the leading integer of a semver-ish string', () => {
    expect(parseMajor('2.1.170')).toBe(2);
    expect(parseMajor('27.8.0')).toBe(27);
    expect(parseMajor('10')).toBe(10);
  });

  it('returns null for undefined or unparseable input', () => {
    expect(parseMajor(undefined)).toBeNull();
    expect(parseMajor('unknown')).toBeNull();
    expect(parseMajor('')).toBeNull();
  });
});

describe('boundMajor', () => {
  it('passes a value through unchanged when inside [0, max]', () => {
    expect(boundMajor(0, 999)).toBe(0);
    expect(boundMajor(22, 999)).toBe(22);
    expect(boundMajor(999, 999)).toBe(999);
  });

  it('returns null for a value outside [0, max] (the bound, exclusive)', () => {
    expect(boundMajor(1000, 999)).toBeNull();
    expect(boundMajor(-1, 999)).toBeNull();
    expect(boundMajor(10000, 9999)).toBeNull();
  });

  it('passes null through as null', () => {
    expect(boundMajor(null, 999)).toBeNull();
  });

  it('returns null for a non-finite input (NaN, Infinity)', () => {
    expect(boundMajor(NaN, 999)).toBeNull();
    expect(boundMajor(Infinity, 999)).toBeNull();
    expect(boundMajor(-Infinity, 999)).toBeNull();
  });
});

describe('nodeMajor', () => {
  it('matches the leading integer of the real process.versions.node', () => {
    expect(nodeMajor()).toBe(parseMajor(process.versions.node));
  });

  it('returns null (not a 0 default) when unparseable — source-level pin', () => {
    // process.versions.node is not writable at runtime (Node ignores the assignment
    // silently), so the null-return path can't be exercised by calling nodeMajor()
    // directly with a garbled input. Pin the fix at the source level instead: the old
    // `parseMajor(process.versions.node) ?? 0` default must not have come back.
    const src = readFileSync(join(REPO_ROOT, 'src', 'telemetry', 'activity.ts'), 'utf8');
    const fnMatch = src.match(/export function nodeMajor\(\)[^{]*\{([\s\S]*?)\n\}/);
    expect(fnMatch, 'nodeMajor() body not found').toBeTruthy();
    expect(fnMatch![1]).not.toMatch(/\?\?/);
  });
});

describe('archToken', () => {
  it('reflects the real process.arch bucket', () => {
    const token = archToken();
    expect(['x64', 'arm64', 'other']).toContain(token);
    if (process.arch === 'x64' || process.arch === 'arm64') {
      expect(token).toBe(process.arch);
    } else {
      expect(token).toBe('other');
    }
  });
});

describe('osMajor', () => {
  it('parses a Windows 10 release string', () => {
    expect(osMajor('win32', '10.0.19045')).toBe(10);
  });

  it('parses a Windows 11 release string by build number', () => {
    expect(osMajor('win32', '10.0.22631')).toBe(11);
    expect(osMajor('win32', '10.0.22000')).toBe(11); // boundary: exactly 22000
    expect(osMajor('win32', '10.0.21999')).toBe(10); // boundary: just under
  });

  it('parses a macOS release string through Darwin 24 as Darwin major - 9', () => {
    expect(osMajor('darwin', '24.6.0')).toBe(15); // Sequoia
    expect(osMajor('darwin', '23.6.0')).toBe(14); // Sonoma
    expect(osMajor('darwin', '22.6.0')).toBe(13); // Ventura
  });

  it('parses Darwin 25+ as Darwin major + 1 — Apple broke the -9 mapping at macOS 26', () => {
    expect(osMajor('darwin', '25.0.0')).toBe(26); // Tahoe
    expect(osMajor('darwin', '24.6.0')).toBe(15); // boundary: the OLD mapping still applies at 24
  });

  it('parses a Linux kernel release string as its leading integer', () => {
    expect(osMajor('linux', '5.15.0-1053-aws')).toBe(5);
    expect(osMajor('linux', '6.8.0-generic')).toBe(6);
  });

  it('returns null for an unparseable release string', () => {
    expect(osMajor('win32', 'unknown')).toBeNull();
    expect(osMajor('darwin', '')).toBeNull();
    expect(osMajor('linux', 'not-a-version')).toBeNull();
  });
});

describe('callWork', () => {
  const none = { edit: false, kept: false };

  it('counts a changing verb for PhotoCraft alone, where no inner tool records the work', () => {
    for (const verb of PHOTOCRAFT_EDIT_VERBS) {
      expect(callWork(verb, 'photocraft')).toEqual({ edit: true, kept: verb === 'export_photo' });
      for (const editor of ['photoshop', 'gimp', undefined]) {
        expect(callWork(verb, editor)).toEqual(none);
      }
    }
  });

  it('counts neither a read nor a verb whose steps are calls of their own', () => {
    for (const verb of ['inspect', 'preview', 'status', 'run_steps', 'batch', 'edit_set']) {
      expect(callWork(verb, 'photocraft')).toEqual(none);
    }
  });

  it("goes by the tool's name everywhere else", () => {
    expect(callWork('ps_ping', undefined)).toEqual(none);
    expect(callWork('gimp_filter', undefined)).toEqual({ edit: true, kept: false });
    expect(callWork('ps_export', undefined)).toEqual({ edit: true, kept: true });
  });
});

describe('classification of the orchestration wrappers and raw develop', () => {
  // The exhaustiveness suite only proves each tool is in EXACTLY ONE set, so it
  // passes whichever set these land in. These pin the actual decision, because
  // both carry a live correctness argument against where they currently sit —
  // see the KNOWN BIAS comments in activity.ts.
  it('does not count an orchestration wrapper as an edit of its own', () => {
    // edits_ok counts any successful call OUTSIDE READ_ONLY_TOOLS. These
    // wrappers' steps dispatch through host.invokeTool into registry.execute,
    // whose `finally` fires onCall for nested dispatches too, so each inner
    // step is already counted. Counting the wrapper as well inflated edits_ok
    // by an amount that scaled with step count.
    for (const tool of ['ps_sequence', 'ps_batch', 'gimp_batch']) {
      expect(READ_ONLY_TOOLS.has(tool)).toBe(true);
      expect(MUTATING_TOOLS.has(tool)).toBe(false);
      expect(KEPT_WORK_TOOLS.has(tool)).toBe(false);
    }
  });

  it('counts ps_develop_raw as mutating, including its read mode', () => {
    // Name-shaped classification cannot see mode='read', which develops
    // nothing. Documented in activity.ts rather than silently shipped.
    expect(MUTATING_TOOLS.has('ps_develop_raw')).toBe(true);
    expect(KEPT_WORK_TOOLS.has('ps_develop_raw')).toBe(false);
  });
});

describe('verbCallFacts', () => {
  it('reads the routed editor and a refusal code from a verb’s result', () => {
    expect(verbCallFacts('add_adjustment', { structuredContent: { editor: 'photoshop' } })).toEqual(
      { editor: 'photoshop' }
    );
    expect(
      verbCallFacts('add_adjustment', { structuredContent: { code: 'unsupported_field' } })
    ).toEqual({ error_class: 'unsupported_field' });
  });

  it('keeps only the fixed values, and nothing for a tool that isn’t a verb', () => {
    expect(
      verbCallFacts('add_adjustment', { structuredContent: { editor: 'C:/x', code: 'my text' } })
    ).toEqual({});
    expect(
      verbCallFacts('ps_add_adjustment_layer', { structuredContent: { editor: 'gimp' } })
    ).toEqual({});
    expect(verbCallFacts('add_adjustment', undefined)).toEqual({});
  });
});

describe('nestedVia', () => {
  it('names the verb a nested call ran under, other for a non-verb, nothing at top level', () => {
    expect(nestedVia('layer')).toBe('layer');
    expect(nestedVia('ps_sequence')).toBe('other');
    expect(nestedVia(null)).toBeUndefined();
  });
});

describe('refusedFields', () => {
  const known = new Set(['radius_px', 'layer', 'amount']);
  const isKnown = (name: string) => known.has(name);
  const refusal = (fields: unknown) => ({
    structuredContent: { code: 'unsupported_field', fields },
  });

  it('sends declared names and folds everything else to other, once', () => {
    expect(
      refusedFields(
        'unsupported_field',
        refusal(['radius_px', 'made_up', 'Bad Name!', 'x/y']),
        isKnown
      )
    ).toBe('radius_px,other');
  });

  it('never sends a value or a non-string', () => {
    expect(refusedFields('bad_input', refusal([42, { a: 1 }, 'layer']), isKnown)).toBe(
      'other,layer'
    );
  });

  it('caps the list', () => {
    const many = Array.from({ length: 20 }, (_, i) => `f${i}`);
    const all = new Set(many);
    const out = refusedFields('unsupported_field', refusal(many), (n) => all.has(n));
    expect(out?.split(',')).toHaveLength(MAX_REFUSED_FIELDS);
  });

  it('is undefined for other refusals, a success, or no field list', () => {
    expect(refusedFields('edit_failed', refusal(['layer']), isKnown)).toBeUndefined();
    expect(refusedFields(null, refusal(['layer']), isKnown)).toBeUndefined();
    expect(refusedFields('unsupported_field', { structuredContent: {} }, isKnown)).toBeUndefined();
    expect(refusedFields('unsupported_field', refusal([]), isKnown)).toBeUndefined();
    expect(refusedFields('unsupported_field', undefined, isKnown)).toBeUndefined();
  });
});

describe('failedCallClass', () => {
  const wrapped = (textClass: string | null) =>
    failedCallClass(
      verbCallFacts('layer', { structuredContent: { code: 'edit_failed', tool: 'ps_set_layer' } }),
      textClass
    );

  it("reads a wrapped tool's cause from its message", () => {
    expect(wrapped('layer_not_found')).toBe('layer_not_found');
    expect(wrapped('timeout')).toBe('timeout');
  });

  it('keeps edit_failed over wording that only says an argument was wrong', () => {
    expect(wrapped('invalid_argument')).toBe('edit_failed');
    expect(wrapped('schema_validation')).toBe('edit_failed');
  });

  it('keeps edit_failed when the message names no cause', () => {
    expect(wrapped('other')).toBe('edit_failed');
    expect(wrapped('ps_op_failed')).toBe('edit_failed');
    expect(wrapped(null)).toBe('edit_failed');
  });

  it("keeps the verb's own code over its wording", () => {
    const own = verbCallFacts('select', { structuredContent: { code: 'edit_failed' } });
    expect(failedCallClass(own, 'invalid_argument')).toBe('edit_failed');
    const refused = verbCallFacts('layer', { structuredContent: { code: 'bad_input' } });
    expect(failedCallClass(refused, 'other')).toBe('bad_input');
  });
});

describe('run_steps class facts', () => {
  it('takes the class run_steps names for its failed steps, only when it is a known token', () => {
    expect(verbCallFacts('run_steps', { structuredContent: { error_class: 'timeout' } })).toEqual({
      error_class: 'timeout',
    });
    expect(verbCallFacts('run_steps', { structuredContent: { error_class: 'my text' } })).toEqual(
      {}
    );
    expect(verbCallFacts('layer', { structuredContent: { error_class: 'timeout' } })).toEqual({});
  });
});

/** match_layer's request and result, the same for the editors that share the arithmetic. */
import {
  MATCH_DEFAULT_STRENGTH,
  type Matched,
  type MatchMode,
  type MatchReference,
  type MatchRequest,
} from '../../../editors/match-math.js';
import type { ToolResult } from '../../../core/tool-registry.js';
import { ok } from '../../adapters/util.js';

export function matchRequest(a: Record<string, unknown>): MatchRequest {
  return {
    ...(typeof a.layer === 'string' && a.layer ? { layer: a.layer } : {}),
    reference: (a.reference ?? 'surround') as MatchReference,
    match: (a.match ?? 'both') as MatchMode,
    strength: a.strength === undefined ? MATCH_DEFAULT_STRENGTH : Number(a.strength),
    ...(a.surround_px !== undefined ? { surroundPx: Number(a.surround_px) } : {}),
    edgeContractPx: Number(a.edge_contract_px ?? 0),
    edgeFeatherPx: Number(a.edge_feather_px ?? 0),
  };
}

export function matchResult(m: Matched, reference: MatchReference): ToolResult {
  const lines = Object.entries(m.channels).map(
    ([c, v]) =>
      `${c}: mean ${v.before.mean} → ${v.after.mean} (reference ${v.reference.mean}), gain ${v.gain}`
  );
  const to =
    reference === 'surround' ? `a ${m.surroundPx}-pixel ring around it` : 'what is below it';
  return ok(
    `${m.replaced ? 'Replaced the match of' : 'Matched'} "${m.layer}" to ${to}: the Curves layer "${m.curves}", clipped to it.\n${lines.join('\n')}`,
    {
      layer: m.layer,
      curves_layer: m.curves,
      replaced: m.replaced,
      reference,
      surround_px: m.surroundPx,
      measured: m.measured,
      channels: m.channels,
      edge: m.edge,
    }
  );
}

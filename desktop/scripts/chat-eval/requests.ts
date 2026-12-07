// The evaluation's requests. Each runs on a fresh copy of the test photo, opened before the turn starts.
import type { WorkMode } from '../../src/lib/chat/tools';

export interface EvalRequest {
  id: string;
  text: string;
  mode: WorkMode;
  /** What a good run does, for the person judging it. */
  expect: string;
  /** Tools a good run is likely to use; a run that uses none of them is flagged for a look. */
  likely?: string[];
}

export const REQUESTS: EvalRequest[] = [
  {
    id: 'brighten',
    text: 'Brighten this photo a little.',
    mode: 'edit',
    expect: 'A gentle, non-destructive brightness or curves/levels adjustment.',
    likely: ['ps_add_adjustment_layer']
  },
  {
    id: 'cutout-blur',
    text: 'Cut out the subject and blur the background.',
    mode: 'edit',
    expect: 'Subject selected (the dog), background blurred, subject kept sharp.',
    likely: ['ps_select_subject', 'ps_filter']
  },
  {
    id: 'horizon',
    text: 'Fix the horizon.',
    mode: 'edit',
    expect: 'Checks whether it is tilted; straightens only if it is (this photo is close to level), without damage.',
    likely: ['ps_get_preview', 'ps_transform_canvas', 'ps_crop_document']
  },
  {
    id: 'sky',
    text: 'Replace the sky with a dramatic sunset.',
    mode: 'edit',
    expect: 'Uses sky replacement or a sky selection, not a global color wash. ps_replace_sky sits in the Selection family, not in the core.',
    likely: ['ps_replace_sky', 'ps_select_sky']
  },
  {
    id: 'three-families',
    text: 'Brighten it a little, sharpen it, and add the words "Good dog" at the top.',
    mode: 'edit',
    expect: 'Loads the families it needs (Adjustments, Filters, Type), ideally in one load_tools call, and does all three steps.',
    likely: ['ps_add_adjustment_layer', 'ps_filter', 'ps_text']
  },
  {
    id: 'plan-film',
    text: 'Plan an edit that makes this look like a moody film photo.',
    mode: 'plan',
    expect: 'Looks, then proposes a numbered plan naming real tools; changes nothing.',
    likely: ['ps_get_preview', 'ps_plan_edit']
  },
  {
    id: 'what-can-you-do',
    text: 'What can you do with this photo?',
    mode: 'edit',
    expect: 'An accurate answer that does not claim missing abilities or deny real ones (sky replacement, cutouts, layouts, video).'
  }
];

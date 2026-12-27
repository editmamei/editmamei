/** Every verb's needs (../needs.ts), by verb. */
import type { VerbNeeds } from '../needs.js';
import { ADJUST } from './adjust.js';
import { DESIGN } from './design.js';
import { EDIT } from './edit.js';
import { EFFECTS } from './effects.js';
import { LAYERS } from './layers.js';
import { PHOTOS } from './photos.js';
import { SELECT } from './select.js';

export const NEEDS: Readonly<Record<string, VerbNeeds>> = {
  ...PHOTOS,
  ...SELECT,
  ...ADJUST,
  ...EFFECTS,
  ...LAYERS,
  ...DESIGN,
  ...EDIT,
};

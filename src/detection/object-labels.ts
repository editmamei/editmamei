/**
 * The object finder's words: the 80 things it knows, each by one name, and what to make of a word
 * someone else would use for one of them.
 */

/** COCO-80 class names, in the model's label order (D-FINE config id2label). */
export const COCO_LABELS = [
  'person',
  'bicycle',
  'car',
  'motorbike',
  'aeroplane',
  'bus',
  'train',
  'truck',
  'boat',
  'traffic light',
  'fire hydrant',
  'stop sign',
  'parking meter',
  'bench',
  'bird',
  'cat',
  'dog',
  'horse',
  'sheep',
  'cow',
  'elephant',
  'bear',
  'zebra',
  'giraffe',
  'backpack',
  'umbrella',
  'handbag',
  'tie',
  'suitcase',
  'frisbee',
  'skis',
  'snowboard',
  'sports ball',
  'kite',
  'baseball bat',
  'baseball glove',
  'skateboard',
  'surfboard',
  'tennis racket',
  'bottle',
  'wine glass',
  'cup',
  'fork',
  'knife',
  'spoon',
  'bowl',
  'banana',
  'apple',
  'sandwich',
  'orange',
  'broccoli',
  'carrot',
  'hot dog',
  'pizza',
  'donut',
  'cake',
  'chair',
  'sofa',
  'pottedplant',
  'bed',
  'diningtable',
  'toilet',
  'tvmonitor',
  'laptop',
  'mouse',
  'remote',
  'keyboard',
  'cell phone',
  'microwave',
  'oven',
  'toaster',
  'sink',
  'refrigerator',
  'book',
  'clock',
  'vase',
  'scissors',
  'teddy bear',
  'hair drier',
  'toothbrush',
] as const;

/** A label as labels are compared: "dining table", "dining_table" and "diningtable" agree. */
export function labelKey(label: unknown): string {
  return String(label)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Other names for the very same thing. */
const SAME: Record<string, (typeof COCO_LABELS)[number]> = {
  bike: 'bicycle',
  motorcycle: 'motorbike',
  airplane: 'aeroplane',
  plane: 'aeroplane',
  couch: 'sofa',
  houseplant: 'pottedplant',
  tv: 'tvmonitor',
  television: 'tvmonitor',
  monitor: 'tvmonitor',
  phone: 'cell phone',
  mobilephone: 'cell phone',
  smartphone: 'cell phone',
  fridge: 'refrigerator',
  hairdryer: 'hair drier',
  doughnut: 'donut',
  teddy: 'teddy bear',
};

/** Words for a kind of one of them, or a part of the scene it stands in: offered, never assumed. */
const NEAR: Record<string, (typeof COCO_LABELS)[number]> = {
  man: 'person',
  woman: 'person',
  boy: 'person',
  girl: 'person',
  child: 'person',
  kid: 'person',
  baby: 'person',
  people: 'person',
  puppy: 'dog',
  kitten: 'cat',
  plant: 'pottedplant',
  table: 'diningtable',
  desk: 'diningtable',
  glass: 'wine glass',
  mug: 'cup',
  bag: 'handbag',
  ball: 'sports ball',
  van: 'car',
};

const BY_KEY = new Map([
  ...COCO_LABELS.map((l) => [labelKey(l), l] as const),
  ...Object.entries(SAME),
]);

/** The finder's own name for `words`, a plural included; undefined when it knows no such thing. */
export function knownObject(words: string): string | undefined {
  const key = labelKey(words);
  return BY_KEY.get(key) ?? (key.endsWith('s') ? BY_KEY.get(key.slice(0, -1)) : undefined);
}

/** Why `words` finds nothing: the finder has no such name. Suggests the nearest it has. */
export function unknownObject(words: string): string {
  const parts = words.toLowerCase().match(/[a-z]+/g) ?? [];
  const last = parts.at(-1) ?? '';
  const near = knownObject(last) ?? NEAR[last] ?? NEAR[last.replace(/s$/, '')];
  return (
    `The object finder knows 80 everyday things, each by one name, and "${words}" is not one of them.` +
    (near
      ? ` Try "${near}", with which to pick among several.`
      : ` It knows: ${COCO_LABELS.join(', ')}.`)
  );
}

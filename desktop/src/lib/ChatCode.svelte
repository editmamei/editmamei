<script lang="ts" module>
  /** The QR code of CHAT_ADDRESS (remote.ts), a character for each square. Another address needs another drawing. */
  export const CODE = [
    '#######...##.#..#.#######',
    '#.....#...###.##..#.....#',
    '#.###.#.##..#.###.#.###.#',
    '#.###.#.###.#####.#.###.#',
    '#.###.#.#..##...#.#.###.#',
    '#.....#.#####..##.#.....#',
    '#######.#.#.#.#.#.#######',
    '........#..#..##.........',
    '#.#####..#.#.##...#####..',
    '.#####.##.#.##..#..#...#.',
    '.#...###...#..##...###.##',
    '#...##.#.##.#.###.#.....#',
    '.####.##.#.#####.##.#.###',
    '#...##..###.#...#..#.#.#.',
    '#.#.#.##......###.####.##',
    '#.###..#..#...#######...#',
    '#.#####..############.#..',
    '........#..#.#.##...##...',
    '#######.........#.#.#.###',
    '#.....#.#.##..#.#...##...',
    '#.###.#.##.###.######.#..',
    '#.###.#.####.#.####.#####',
    '#.###.#.##...##.##...##.#',
    '#.....#....##..#######..#',
    '#######.#.#.####..#######'
  ];
</script>

<script lang="ts">
  // The chat's address as a code for the camera of a phone. Always dark on white, with the white edge a camera needs.
  import { CHAT_ADDRESS } from './remote';

  const edge = 4;
  const size = CODE.length + 2 * edge;
  const path = CODE.flatMap((row, y) => [...row.matchAll(/#+/g)].map((m) => `M${m.index + edge} ${y + edge}h${m[0].length}v1h-${m[0].length}z`)).join('');
</script>

<svg viewBox="0 0 {size} {size}" class="size-32 rounded-lg border border-prompt-border" role="img" aria-label="A code that opens {CHAT_ADDRESS} on a phone" shape-rendering="crispEdges" style="forced-color-adjust: none">
  <rect width={size} height={size} fill="#fff" />
  <path d={path} fill="#000" />
</svg>

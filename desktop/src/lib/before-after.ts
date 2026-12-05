// The before and after slider's arithmetic: pure, so it is unit tested. A position is a percentage, 0 (all "after") to 100 (all "before").

export const clampPct = (n: number): number => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 50);

/** The slider position for a pointer at `clientX` over a box starting at `left` that is `width` wide. */
export function pctFromPointer(clientX: number, left: number, width: number): number {
  if (!(width > 0)) return 50;
  return clampPct(((clientX - left) / width) * 100);
}

/** The position after a key: arrows move 5 points, Home and End go to the ends. Other keys leave it. */
export function nudge(pct: number, key: string): number {
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return clampPct(pct - 5);
    case 'ArrowRight':
    case 'ArrowUp':
      return clampPct(pct + 5);
    case 'Home':
      return 0;
    case 'End':
      return 100;
    default:
      return pct;
  }
}

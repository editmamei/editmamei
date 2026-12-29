// The keyboard rules of ChoiceList, the dropdown for choices that are whole sentences. They follow a native select.

export interface Choice {
  value: string;
  label: string;
}

/** What a key does: move to a row, take the row, or close. `null` leaves the key to the page. */
export type KeyMove = { open: true; at: number } | { take: number } | { close: true; keepKey: boolean } | null;

/** What a key press means, for `count` rows with the row `at` marked. */
export function keyMove(key: string, open: boolean, at: number, count: number): KeyMove {
  if (!open) return ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key) ? { open: true, at } : null;
  const to = (n: number): KeyMove => ({ open: true, at: Math.max(0, Math.min(count - 1, n)) });
  switch (key) {
    case 'ArrowDown':
      return to(at + 1);
    case 'ArrowUp':
      return to(at - 1);
    case 'PageDown':
      return to(at + 5);
    case 'PageUp':
      return to(at - 5);
    case 'Home':
      return to(0);
    case 'End':
      return to(count - 1);
    case 'Enter':
    case ' ':
      return { take: at };
    case 'Escape':
      return { close: true, keepKey: false };
    case 'Tab':
      return { close: true, keepKey: true };
    default:
      return null;
  }
}

/**
 * The row that typed text finds: from the marked row on, then from the top. One letter again goes to the next match.
 * The mindsets are all called "The ...", so a label is also found by the word after that.
 */
export function typedRow(labels: string[], typed: string, at: number): number {
  const text = typed.toLowerCase();
  const again = [...text].every((c) => c === text[0]);
  const find = again ? text[0] : text;
  const start = again ? at + 1 : at;
  for (let i = 0; i < labels.length; i++) {
    const row = (start + i) % labels.length;
    const label = labels[row].toLowerCase();
    if (label.startsWith(find) || label.replace(/^the /, '').startsWith(find)) return row;
  }
  return -1;
}

/** A label as a short name and the sentence after it. A label with no short name before a colon is all sentence. */
export function choiceParts(label: string): { name: string; note: string } {
  const m = /^([^:.]{1,40}): +(.+)$/s.exec(label);
  return m ? { name: m[1], note: m[2] } : { name: '', note: label };
}

/** Documents where this session left an active PhotoCraft selection, by document id. */
const withSelection = new Set<string>();

export function pcHasSelection(doc: string): boolean {
  return withSelection.has(doc);
}

export function setPcSelection(doc: string, selected: boolean): void {
  if (selected) withSelection.add(doc);
  else withSelection.delete(doc);
}

/** For tests. */
export function resetPhotoCraftSelections(): void {
  withSelection.clear();
}

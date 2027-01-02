/** `words` with the article they take: "a curves layer", "an exposure layer". */
export const withArticle = (words: string): string =>
  `${/^[aeiou]/i.test(words) ? 'an' : 'a'} ${words}`;

// Spacing and diff markers are ignored: models copy the words but not the layout.
const bare = (line: string) => line.replace(/^\s*[+-]/, '').replace(/\s+/g, '');

/**
 * Whether every line of a quote appears in the source. Lines are checked one
 * by one, since a quote from a diff often skips what lies between them. This
 * shows the text is real, not that it supports the claim made about it. An empty
 * list quotes nothing, so nothing in it can be made up.
 */
export function quoteFound(quote: unknown, source: string): boolean {
  const quotes = Array.isArray(quote) ? quote : [quote];
  if (quotes.some((q) => typeof q !== 'string')) return false;
  const haystack = source.split('\n').map(bare).join('\n');
  // A quote may also be wrapped differently from the source.
  const joined = haystack.replaceAll('\n', '');
  return (quotes as string[]).every((q) => {
    const lines = q.split('\n').map(bare).filter((l) => /[\p{L}\p{N}]/u.test(l));
    if (!lines.length) return false;
    return lines.every((l) => haystack.includes(l)) || joined.includes(lines.join(''));
  });
}

// Values typed into text (amounts, counts, times) instead of coming from facts.yaml or rules.yaml. Pure.

/** Numbers and amounts typed into text, ignoring {{placeholders}}, HTML comments and ordered-list markers. */
export function findLiterals(body: string): string[] {
  const text = body
    .replace(/\{\{[\s\S]*?\}\}/g, ' ') // values filled from facts/rules
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*\d+\.\s/gm, ' '); // ordered-list markers
  return [...text.matchAll(/\$?\d[\d,.:]*\s?%?/g)].map((m) => m[0].trim().replace(/[.,:]+$/, ''));
}

const bare = (lit: string) => lit.replace(/[$%,\s]/g, '');

/** The literals in a text that its allow_literals don't cover (entries like "2:00 PM" are allowed token by token). */
export function disallowedLiterals(body: string, allow: string[]): string[] {
  const allowed = new Set(allow.flatMap((a) => [bare(a), ...findLiterals(a).map(bare)]));
  return [...new Set(findLiterals(body))].filter((lit) => !allowed.has(bare(lit)));
}

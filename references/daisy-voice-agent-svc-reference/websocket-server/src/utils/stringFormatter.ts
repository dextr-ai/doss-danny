function newlineReplacer(_key: string, value: unknown) {
  if (typeof value === 'string') {
    return value.replace(/[\r\n]+/g, ' ');
  }
  return value;
}

export function cleanStringFields<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj, newlineReplacer));
}

/** The text with `& < > " '` escaped, to put inside HTML. */
export function escapeHtml(text: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return text.replace(/[&<>"']/g, (char) => entities[char] || char);
}

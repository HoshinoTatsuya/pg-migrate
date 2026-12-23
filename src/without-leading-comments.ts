/**
 * A statement without the comments (`--` lines, nested block comments) and spaces before it (the migration file header
 * among them). The statement itself is untouched, comments inside it included. Only comments: empty.
 */
export function withoutLeadingComments(text: string): string {
  let at = 0;
  while (at < text.length) {
    if (/\s/.test(text[at] as string)) {
      at += 1;
    } else if (text.startsWith('--', at)) {
      const end = text.indexOf('\n', at);
      at = end === -1 ? text.length : end + 1;
    } else if (text.startsWith('/*', at)) {
      let depth = 1;
      at += 2;
      while (at < text.length && depth > 0) {
        const step = text.startsWith('/*', at) ? 1 : text.startsWith('*/', at) ? -1 : 0;
        depth += step;
        at += step === 0 ? 1 : 2;
      }
    } else {
      return text.slice(at);
    }
  }
  return '';
}

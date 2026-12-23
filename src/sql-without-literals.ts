/**
 * Statement text without comments (`--`, nested `/* … *\/`), strings
 * (`'…'`, `E'…'` with `\'`, `$tag$…$tag$`) and quoted identifiers: in their
 * place, a space. It is used to look for what the server sees as code: `$1` in a comment
 * or a string is not a parameter. An unclosed string or comment: the rest up to
 * the end of the text is treated as data (the server rejects such a statement anyway).
 * `keepIdentifiers`: quoted identifiers stay as they are, to read the names of objects.
 */
export function sqlWithoutLiterals(text: string, options: { keepIdentifiers?: boolean } = {}): string {
  let out = '';
  let i = 0;
  const skipTo = (end: number): void => {
    out += ' ';
    i = end;
  };
  while (i < text.length) {
    const char = text[i] as string;
    const next = text[i + 1];
    if (char === '-' && next === '-') {
      const end = text.indexOf('\n', i);
      skipTo(end === -1 ? text.length : end);
      continue;
    }
    if (char === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth += 1;
          j += 2;
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      skipTo(j);
      continue;
    }
    if (char === "'" || char === '"') {
      const escapes =
        char === "'" && /[eE]/.test(text[i - 1] ?? '') && !/[\p{L}\p{N}_$]/u.test(text[i - 2] ?? '');
      let j = i + 1;
      while (j < text.length) {
        if (escapes && text[j] === '\\') {
          j += 2;
        } else if (text[j] === char && text[j + 1] === char) {
          j += 2;
        } else if (text[j] === char) {
          j += 1;
          break;
        } else {
          j += 1;
        }
      }
      if (char === '"' && options.keepIdentifiers === true) {
        out += text.slice(i, j);
        i = j;
      } else {
        skipTo(Math.min(j, text.length));
      }
      continue;
    }
    if (char === '$' && !/[\p{L}\p{N}_$]/u.test(text[i - 1] ?? '')) {
      const tag = /^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(text.slice(i))?.[0];
      if (tag !== undefined) {
        const end = text.indexOf(tag, i + tag.length);
        skipTo(end === -1 ? text.length : end + tag.length);
        continue;
      }
    }
    out += char;
    i += 1;
  }
  return out;
}

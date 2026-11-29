/**
 * Actions of a compound `ALTER TABLE t a, b, c`, split on top-level commas
 * (not inside parentheses, strings or quoted identifiers). Each one except
 * the first is returned prefixed with `ALTER TABLE _ `, so that the lock rules
 * recognize it the same way as a separate statement. Not `ALTER TABLE`, or a single
 * action: `[statement]`.
 */
export function alterTableActions(statement: string): string[] {
  if (!/^ALTER\s+TABLE\b/i.test(statement)) {
    return [statement];
  }
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < statement.length; i += 1) {
    const char = statement[i];
    if (char === "'" || char === '"') {
      const close = statement.indexOf(char, i + 1);
      i = close === -1 ? statement.length : close;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(statement.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(statement.slice(start));
  return parts.map((part, index) => (index === 0 ? part.trim() : `ALTER TABLE _ ${part.trim()}`));
}

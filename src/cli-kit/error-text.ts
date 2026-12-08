/**
 * The text of a failure for a CLI, built from fields only: `message`, and for driver errors `code`, `detail`
 * and `hint`; causes are walked through `.cause` (at most 6 deep) and a cause whose message the outer one
 * already contains adds nothing. Never `util.inspect` or `JSON.stringify` of an error: Node.js keeps the input
 * of a URL parse error on the error object, the password with it. `debug` adds the stacks.
 */
export function errorText(error: unknown, debug: boolean): string {
  const lines: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 6 && current !== undefined && current !== null && !seen.has(current);
    depth += 1
  ) {
    seen.add(current);
    if (!(typeof current === 'object' && typeof (current as { message?: unknown }).message === 'string')) {
      lines.push(depth === 0 ? String(current) : `cause: ${String(current)}`);
      break;
    }
    const item = current as {
      message: string;
      code?: unknown;
      detail?: unknown;
      hint?: unknown;
      stack?: unknown;
    };
    const known = lines.join('\n');
    if (depth === 0 || !known.includes(item.message)) {
      lines.push(depth === 0 ? item.message : `cause: ${item.message}`);
    }
    for (const field of ['detail', 'hint'] as const) {
      const value = item[field];
      if (typeof value === 'string' && value !== '' && !lines.join('\n').includes(value)) {
        lines.push(`${field}: ${value}`);
      }
    }
    if (debug && typeof item.stack === 'string') {
      lines.push(item.stack.split('\n').slice(1).join('\n'));
    }
    current = (current as { cause?: unknown }).cause;
  }
  return lines.join('\n');
}

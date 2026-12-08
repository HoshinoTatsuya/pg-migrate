/**
 * The error and its causes, outermost first, at most `depth` deep (a cause cycle cannot loop). Values that
 * are not errors end the chain but are included: a thrown string is a cause too.
 */
export function causeChain(error: unknown, depth = 8): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  while (chain.length < depth && !chain.includes(current)) {
    chain.push(current);
    if (!(current instanceof Error) || current.cause === undefined) {
      break;
    }
    current = current.cause;
  }
  return chain;
}

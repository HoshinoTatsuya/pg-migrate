import { valueText } from './value-text';
/**
 * A failure after a session disconnect carries the disconnect reason: "not queryable" of the next
 * query explains nothing. An already extended failure is not extended a second time.
 */
export function withLostConnection(error: unknown, lost: Error | undefined): unknown {
  if (lost === undefined || (error as { lostConnection?: unknown } | null)?.lostConnection === lost) {
    return error;
  }
  const text = error instanceof Error ? error.message : valueText(error);
  return Object.assign(
    new Error(`${text}\nmigrator connection closed by the server: ${lost.message}`, { cause: error }),
    { lostConnection: lost },
  );
}

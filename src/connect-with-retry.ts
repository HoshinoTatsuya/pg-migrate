import { Client, type ClientConfig } from 'pg';

import { abortableDelay } from './abortable-delay';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { TIMER_LIMIT } from './constants/timer-limit.constant';
import { valueText } from './value-text';

/**
 * Connection with retries until a deadline. The migrator starts next to the database
 * (`depends_on: service_started` does not wait for readiness), and in the first seconds after
 * a host reboot the database refuses. Every attempt is a log line;
 * the deadline is a refusal with the number of attempts and the last reason.
 *
 * A new attempt is made only if at least
 * `MIGRATE_DEFAULTS.MIN_CONNECT_ATTEMPT_MS` is left until the deadline (or the caller's own ceiling,
 * if it is smaller): an attempt with a ceiling of a few ms achieves nothing and
 * replaces the real failure cause with a timeout.
 *
 * `retryable(error)` (default: every failure is retried) returning false stops at once: a wrong password or
 * a missing database does not get better in a minute. The thrown error keeps the last failure in `cause`
 * (its `code` tells a refused port from a failed login without reading the text).
 *
 * The returned client has an `'error'` handler (a log line): without a listener, the server
 * closing the session while no query is active crashes the process.
 */
export async function connectWithRetry(
  config: ClientConfig,
  deadlineMs: number,
  intervalMs: number,
  log: (line: string) => void,
  options: { readonly signal?: AbortSignal; readonly retryable?: (error: unknown) => boolean } = {},
): Promise<Client> {
  // NaN in the deadline or the interval makes the comparison with the deadline always false:
  // retries would go on forever. A deadline above the timer ceiling would become the ceiling
  // of an attempt, and setTimeout turns it into 1 ms: no attempt would make it.
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > TIMER_LIMIT.MAX_DELAY_MS) {
    throw new Error(
      `connectWithRetry: deadlineMs must be a number greater than zero and at most ${TIMER_LIMIT.MAX_DELAY_MS}, got ${deadlineMs}`,
    );
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new Error(`connectWithRetry: intervalMs must be a non-negative number, got ${intervalMs}`);
  }
  const startedAt = Date.now();
  let attempt = 0;
  for (;;) {
    options.signal?.throwIfAborted();
    attempt += 1;
    // An attempt is no longer than what is left until the deadline: without a connection ceiling, a host
    // that silently drops packets (security group, route black hole) would hold
    // ONE attempt until the OS TCP timeout: minutes on top of the deadline.
    const remaining = Math.max(1, deadlineMs - (Date.now() - startedAt));
    const ownCeiling = config.connectionTimeoutMillis;
    const client = new Client({
      ...config,
      connectionTimeoutMillis:
        ownCeiling !== undefined && ownCeiling > 0 ? Math.min(ownCeiling, remaining) : remaining,
    });
    // Cancellation also interrupts the attempt itself: without it, the attempt would wait for the connection
    // ceiling (up to the whole deadline) instead of leaving at once.
    const onAbort = (): void => {
      (
        client as unknown as { connection?: { stream?: { destroy?: () => void } } }
      ).connection?.stream?.destroy?.();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await client.connect();
      client.on('error', (error: Error) => log(`database connection closed: ${error.message}`));
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      options.signal?.throwIfAborted();
      const reason = error instanceof Error ? error.message : valueText(error);
      // A wrong password, a missing database, a certificate the client refuses: another attempt gets the
      // same answer, so waiting out the deadline only hides the cause for a minute.
      if (options.retryable !== undefined && !options.retryable(error)) {
        throw new Error(`Database connection refused (attempt ${attempt}, not retried): ${reason}`, {
          cause: error,
        });
      }
      const floor =
        ownCeiling !== undefined && ownCeiling > 0
          ? Math.min(ownCeiling, MIGRATE_DEFAULTS.MIN_CONNECT_ATTEMPT_MS)
          : MIGRATE_DEFAULTS.MIN_CONNECT_ATTEMPT_MS;
      // What is left after the pause is below the threshold: the next attempt would achieve nothing.
      if (deadlineMs - (Date.now() - startedAt + intervalMs) < Math.min(floor, deadlineMs)) {
        throw new Error(
          `Database unreachable within ${deadlineMs} ms (${attempt} attempts), last reason: ${reason}`,
          { cause: error },
        );
      }
      log(`database not answering yet (attempt ${attempt}): ${reason}`);
      await abortableDelay(intervalMs, options.signal);
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
}

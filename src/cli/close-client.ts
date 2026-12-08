import type { Client } from 'pg';

/**
 * Ends the session without hanging the process: after the socket was destroyed (a second signal) `end()` may
 * never settle, and Postgres releases the session's advisory lock with the session anyway.
 */
export async function closeClient(client: Client): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    client.end().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 2_000);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
}

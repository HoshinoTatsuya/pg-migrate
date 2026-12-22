import type { Client } from 'pg';

/**
 * Runs `work` with a `transaction` that joins every call into ONE transaction of the session: `BEGIN` before the
 * first, `COMMIT` when `work` is done, `ROLLBACK` when it fails. Without savepoints, which an ordinary nested
 * transaction would add and Postgres treats differently: a value of `ALTER TYPE … ADD VALUE` cannot be used in the
 * transaction that adds it unless the type was created in it at the outermost level, and `SET TRANSACTION` has to
 * be the first statement. What `work` runs before the first `transaction` stays outside.
 */
export async function oneTransaction(
  client: Client,
  work: (transaction: (body: () => Promise<unknown>) => Promise<unknown>) => Promise<void>,
): Promise<void> {
  let open = false;
  try {
    await work(async (body) => {
      if (!open) {
        await client.query('BEGIN');
        open = true;
      }
      return body();
    });
    if (open) {
      await client.query('COMMIT');
    }
  } catch (error) {
    if (open) {
      // The work's own failure is the one to report; on a lost connection the server rolls back itself.
      await client.query('ROLLBACK').catch(() => undefined);
    }
    throw error;
  }
}

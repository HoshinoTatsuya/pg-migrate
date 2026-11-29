import type { Client } from 'pg';

/** `lock_timeout` of the migrator session (per session: the migrator holds its own connection). */
export async function setLockTimeout(client: Client, ms: number): Promise<void> {
  await client.query("SELECT set_config('lock_timeout', $1, false)", [`${ms}ms`]);
}

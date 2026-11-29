import { connectWithRetry, runMigrations } from '@hoshinotatsuya/pg-migrate';

/** The deploy step that runs before the new version starts (Kubernetes job, init container, release phase). */
export async function deploy(databaseUrl: string): Promise<void> {
  const client = await connectWithRetry({ connectionString: databaseUrl }, 60_000, 2_000, console.log);
  try {
    await runMigrations(client, {
      lockKey: 'billing:schema-migrations', // a second replica waits here instead of migrating in parallel
      migrationsFolder: './drizzle', // the drizzle-kit output folder, 0.x or 1.x layout
      log: console.log,
    });
  } finally {
    await client.end();
  }
}

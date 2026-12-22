import type { Client } from 'pg';

import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { runMigrations } from './run-migrations';
import { migrationNames } from './testing/migration-names';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';
import { waitUntil } from './testing/wait-until';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const BASE = 1_700_000_000_000;
const TABLE = {
  tag: '0000_big',
  when: BASE,
  statements: [
    'CREATE TABLE big (id integer, name text)',
    "INSERT INTO big SELECT g, 'n' || (g % 10) FROM generate_series(1, 100) g",
    'CREATE TABLE dup (k integer)',
    'INSERT INTO dup VALUES (1), (1)',
  ],
};
const CIC = {
  tag: '0001_idx',
  when: BASE + 1000,
  statements: [
    `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS big_name_idx ON big (name)`,
  ],
};
const COLUMN = { tag: '0002_col', when: BASE + 2000, statements: ['ALTER TABLE big ADD COLUMN note text'] };

/**
 * `CREATE INDEX CONCURRENTLY` and INVALID indexes on a real Postgres 17:
 * a writing holder (CIC waits for the end of every writing transaction), a holder
 * of an old snapshot (REPEATABLE READ), a lock_timeout repeat with `IF NOT EXISTS`.
 */
describeDb(
  'step outside a transaction: CIC, INVALID indexes, its own lock ceiling [needs PG_TEST_URL]',
  () => {
    const harness = migratorDatabase(adminUrl);
    const { state, log, connect } = harness;

    const journalTags = async (client: Client): Promise<string[]> =>
      (
        await client.query<{ created_at: string }>(
          'SELECT created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at',
        )
      ).rows.map((row) => row.created_at);
    const indexValidity = async (client: Client, name: string): Promise<boolean | null> =>
      (
        await client.query<{ valid: boolean }>(
          'SELECT i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1',
          [name],
        )
      ).rows[0]?.valid ?? null;
    /** Table migration in a separate run: then the writing holder holds an already existing table. */
    const withTable = async (client: Client, ...later: Array<typeof CIC>): Promise<void> => {
      state.folder = writeMigrations([TABLE]);
      await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
      state.folder = writeMigrations([TABLE, ...later]);
    };
    const waitingOn = (client: Client, prefix: string) => async (): Promise<boolean> =>
      (
        await client.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND query LIKE $1 AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
          [`%${prefix}%`],
        )
      ).rows.length > 0;

    it("drizzle's own first line (-- drizzle:no-transaction) runs the file outside a transaction on both lines", async () => {
      const client = await connect();
      state.folder = writeMigrations([
        TABLE,
        {
          ...CIC,
          statements: ['-- drizzle:no-transaction\nCREATE INDEX CONCURRENTLY big_name_idx ON big (name)'],
        },
      ]);
      const report = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
      expect(report.steps.map((step) => step.kind)).toEqual(['transaction', 'no-transaction']);
      expect(await indexValidity(client, 'big_name_idx')).toBe(true);
      expect(await journalTags(client)).toHaveLength(2);
      const again = await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
      expect(again.steps).toEqual([]);
    });

    it('a writer holds the table, CIC refused at the ceiling, repeat enabled: refusal with INVALID in the text, nothing in the journal', async () => {
      const client = await connect();
      await withTable(client, CIC);
      const holder = await connect();
      await holder.query('BEGIN');
      await holder.query("INSERT INTO big VALUES (0, 'holder')");
      try {
        const failure = await runMigrations(client, {
          lockKey: 'k',
          migrationsFolder: state.folder,
          log,
          lockTimeoutMs: 300,
          noTransactionLockTimeoutMs: 300,
          lockTimeoutRetry: { attempts: 3, backoffMs: 10 },
        }).catch((error: unknown) => error as Error);
        // Before: attempt 2 with IF NOT EXISTS skipped the INVALID one, "migrations applied".
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toContain('INVALID indexes left: public.big_name_idx');
        expect((failure as Error).message).toContain('DROP INDEX CONCURRENTLY "public"."big_name_idx"');
        expect((failure as Error).message).toContain('outside a transaction');
        expect(await journalTags(client)).toEqual([String(BASE)]);
        expect(await indexValidity(client, 'big_name_idx')).toBe(false);
        expect(state.lines.some((line) => line.includes('attempt 1 of 3'))).toBe(false);
      } finally {
        await holder.query('ROLLBACK');
      }
    });

    it('cleanupInvalidIndexes: the INVALID one left behind is removed, the repeat builds the index intact and writes the journal', async () => {
      const client = await connect();
      await withTable(client, CIC);
      const holder = await connect();
      await holder.query('BEGIN');
      await holder.query("INSERT INTO big VALUES (0, 'holder')");
      const watcher = await connect();
      let released: Promise<unknown> | undefined;
      const release = (): Promise<unknown> => {
        released ??= holder.query('COMMIT');
        return released;
      };
      const releaseOnCleanup = (line: string): void => {
        log(line);
        if (line.includes('removed INVALID index')) {
          void release();
        }
      };
      // The cleanup (DROP INDEX CONCURRENTLY) waits for the same writer; the writer leaves as soon as the cleanup waits for it.
      const dropWaits = waitingOn(watcher, 'DROP INDEX CONCURRENTLY');
      const watching = waitUntil(
        'the cleanup waits for the writer',
        async () => released !== undefined || (await dropWaits()),
        4_000,
      ).then(release, () => undefined);
      const report = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log: releaseOnCleanup,
        noTransactionLockTimeoutMs: 500,
        lockTimeoutRetry: { attempts: 5, backoffMs: 100 },
        cleanupInvalidIndexes: true,
      });
      await release();
      await watching;
      expect(report.steps.map((step) => step.tags)).toEqual([[migrationNames.of('0001_idx')]]);
      expect(await indexValidity(client, 'big_name_idx')).toBe(true);
      expect(await journalTags(client)).toEqual([String(BASE), String(BASE + 1000)]);
      expect(
        state.lines.filter((line) => line.includes('removed INVALID index "public"."big_name_idx"')),
      ).toHaveLength(1);
      expect(
        state.lines.some((line) => line.includes('attempt 1 of 5') && line.includes('outside a transaction')),
      ).toBe(true);
    });

    it('own ceiling of a step outside a transaction: a writer older than lockTimeoutMs, CIC waits for it and passes', async () => {
      const client = await connect();
      await withTable(client, CIC);
      const holder = await connect();
      await holder.query('BEGIN');
      await holder.query("INSERT INTO big VALUES (0, 'holder')");
      const watcher = await connect();
      // The writer leaves 600 ms after CIC started waiting for it: three times longer than lockTimeoutMs.
      const released = waitUntil('CIC waits for the writer', waitingOn(watcher, 'CREATE INDEX CONCURRENTLY'))
        .then(() => new Promise((resolve) => setTimeout(resolve, 600)))
        .finally(() => holder.query('COMMIT'));
      await runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log, lockTimeoutMs: 200 });
      await released;
      expect(await indexValidity(client, 'big_name_idx')).toBe(true);
      // The session ceiling after the step is lockTimeoutMs again, and it is reset at the end.
      expect((await client.query('SHOW lock_timeout')).rows[0].lock_timeout).toBe('0');
    });

    it('a holder of an old snapshot (REPEATABLE READ): CIC waits for it under lock_timeout, 55P03 under a short ceiling', async () => {
      const client = await connect();
      await withTable(client, CIC);
      const holder = await connect();
      await holder.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await holder.query('SELECT count(*) FROM dup');
      try {
        const failure = await runMigrations(client, {
          lockKey: 'k',
          migrationsFolder: state.folder,
          log,
          noTransactionLockTimeoutMs: 300,
        }).catch((error: unknown) => error as Error);
        expect((failure as Error).message).toContain('canceling statement due to lock timeout');
        expect(await indexValidity(client, 'big_name_idx')).toBe(false);
      } finally {
        await holder.query('ROLLBACK');
      }
    });

    it('an INVALID index with the same name appeared before the step: IF NOT EXISTS skipped it, nothing in the journal', async () => {
      const client = await connect();
      await withTable(client, CIC);
      const failure = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        // After the pre-migration check: an unfinished index with the name from the migration (a repeat, someone else's operation).
        beforeMigrate: async (session) => {
          await session
            .query('CREATE UNIQUE INDEX CONCURRENTLY big_name_idx ON big (name)')
            .catch(() => undefined);
        },
      }).catch((error: unknown) => error as Error);
      expect((failure as Error).message).toContain('not recorded in the journal');
      expect(await journalTags(client)).toEqual([String(BASE)]);
    });

    it('an INVALID index appeared during the run, only transactional migrations were expected: refusal by the check AFTER applying', async () => {
      const client = await connect();
      await withTable(client, COLUMN);
      await expect(
        runMigrations(client, {
          lockKey: 'k',
          migrationsFolder: state.folder,
          log,
          beforeMigrate: async (session) => {
            await session
              .query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)')
              .catch(() => undefined);
          },
        }),
      ).rejects.toThrow('INVALID indexes in schema public: dup_k_uidx');
    });

    it('an INVALID index appeared during the repeat pause: the check before the repeat, the migration is not applied', async () => {
      const client = await connect();
      await withTable(client, COLUMN);
      const holder = await connect();
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE big IN ACCESS SHARE MODE');
      const breaker = await connect();
      // The repeat pause is exactly backoffMs: the INVALID index has time to appear before the check before the repeat.
      jest.spyOn(Math, 'random').mockReturnValue(1);
      let broke: Promise<unknown> | undefined;
      const onLine = (line: string): void => {
        log(line);
        if (line.includes('attempt 1 of')) {
          broke = breaker
            .query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)')
            .catch(() => undefined)
            .then(() => holder.query('ROLLBACK'));
        }
      };
      const failure = await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log: onLine,
        lockTimeoutMs: 100,
        lockTimeoutRetry: { attempts: 5, backoffMs: 1_000 },
      }).catch((error: unknown) => error as Error);
      await broke;
      expect((failure as Error).message).toContain('dup_k_uidx');
      const note = await client.query(
        "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'big' AND column_name = 'note'",
      );
      // Without the check before the repeat, ALTER would have passed, and the refusal would come only after applying.
      expect(note.rows[0].n).toBe(0);
    });
  },
);

import { createServer, type Server, type Socket } from 'node:net';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import { Client } from 'pg';

import { connectWithRetry } from './connect-with-retry';
import { LOCK_KEY_HASH, LOCK_KEY_SQL } from './constants/lock-key-hash.constant';
import { NO_TRANSACTION_MARKER } from './constants/no-transaction-marker.constant';
import { POSTGRES_LIMIT } from './constants/postgres-limit.constant';
import { TIMER_LIMIT } from './constants/timer-limit.constant';
import { MigrationRunError } from './migration-run.error';
import { runMigrations } from './run-migrations';
import { createTestDatabase, removeFolder, writeMigrations } from './testing/test-database';

/**
 * On a REAL Postgres: the advisory lock, lock_timeout and an INVALID index are visible
 * only to the server. The URL is PG_TEST_URL (`pnpm test` starts postgres:17 in
 * docker); without the URL the suite is skipped, and jest-assert-no-skipped fails the run.
 */
const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const INIT = {
  tag: '0000_init',
  statements: [
    'CREATE TABLE items (id integer PRIMARY KEY, name text NOT NULL)',
    'CREATE INDEX items_name_idx ON items (name)',
  ],
};
const ADD_COLUMN = { tag: '0001_add_column', statements: ['ALTER TABLE items ADD COLUMN note text'] };

describeDb('runMigrations [needs PG_TEST_URL]', () => {
  let db: { url: string; drop(): Promise<void> };
  let folder = '';
  const clients: Client[] = [];
  const connect = async (): Promise<Client> => {
    const client = new Client({ connectionString: db.url });
    await client.connect();
    clients.push(client);
    return client;
  };
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);

  beforeEach(async () => {
    db = await createTestDatabase(adminUrl as string);
    lines.length = 0;
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) {
      await client.end().catch(() => undefined);
    }
    await db.drop();
    removeFolder(folder);
  });

  const advisoryLocks = async (client: Client): Promise<number> =>
    Number(
      (
        await client.query(
          "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        )
      ).rows[0].n,
    );

  it('applies migrations, a repeat changes nothing; the lock is released and lock_timeout reset', async () => {
    folder = writeMigrations([INIT, ADD_COLUMN]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'svc:schema-migrations', migrationsFolder: folder, log });
    await runMigrations(client, { lockKey: 'svc:schema-migrations', migrationsFolder: folder, log });

    const columns = await client.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'items' ORDER BY 1",
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual(['id', 'name', 'note']);
    const journal = await client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations');
    expect(Number(journal.rows[0].n)).toBe(2);
    expect(await advisoryLocks(client)).toBe(0);
    expect((await client.query('SHOW lock_timeout')).rows[0].lock_timeout).toBe('0');
  });

  it('two parallel migrators: both succeed, every migration applied ONCE', async () => {
    folder = writeMigrations([INIT, ADD_COLUMN]);
    const [first, second] = [await connect(), await connect()];
    const options = { lockKey: 'svc:schema-migrations', migrationsFolder: folder, log };
    await expect(
      Promise.all([runMigrations(first, options), runMigrations(second, options)]),
    ).resolves.toBeDefined();
    const journal = await first.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations');
    expect(Number(journal.rows[0].n)).toBe(2);
  });

  // Without a ceiling the migrator would wait for the holder indefinitely: the test would fail on the jest
  // timeout, not on a wall-clock measurement (on a busy machine such a measurement is flaky).
  it('another transaction holds the table: a lock_timeout refusal with a hint, not an endless wait', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
    removeFolder(folder);
    folder = writeMigrations([INIT, ADD_COLUMN]);

    const holder = await connect();
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE items IN ACCESS SHARE MODE');
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      lockTimeoutMs: 300,
    }).catch((error: unknown) => error as Error);
    await holder.query('ROLLBACK');

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('longer than 300 ms');
    // The refusal rolled the migration back entirely and left neither the lock nor the ceiling in the session.
    const columns = await client.query(
      "SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'items'",
    );
    expect(Number(columns.rows[0].n)).toBe(2);
    expect(await advisoryLocks(client)).toBe(0);
    expect((await client.query('SHOW lock_timeout')).rows[0].lock_timeout).toBe('0');
  });

  it('the second migrator WAITS for the first longer than lock_timeout and does not refuse', async () => {
    folder = writeMigrations([INIT]);
    const [first, second] = [await connect(), await connect()];
    await first.query("SELECT pg_advisory_lock(hashtext('k'))");
    const waiting = runMigrations(second, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      lockTimeoutMs: 100,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await first.query("SELECT pg_advisory_unlock(hashtext('k'))");
    await expect(waiting).resolves.toHaveProperty('deferred', []);
  });

  it('an INVALID index is a refusal BEFORE any change; a _ccnew leftover is only a log line', async () => {
    const client = await connect();
    await client.query('CREATE TABLE dup (k integer)');
    await client.query('INSERT INTO dup VALUES (1), (1)');
    // A real INVALID index: CONCURRENTLY on duplicates fails and leaves the index.
    await client.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)').catch(() => undefined);
    await client.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx_ccnew ON dup (k)').catch(() => undefined);
    const invalid = await client.query('SELECT count(*) AS n FROM pg_index WHERE NOT indisvalid');
    expect(Number(invalid.rows[0].n)).toBe(2);

    folder = writeMigrations([INIT]);
    await expect(runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log })).rejects.toThrow(
      // The whole recipe: the rebuild and how to find the duplicates that block it.
      /REINDEX INDEX CONCURRENTLY "public"\."dup_k_uidx"[\s\S]*find them first with SET enable_indexscan = off/,
    );
    const applied = await client.query("SELECT to_regclass('items') AS t");
    expect(applied.rows[0].t).toBeNull();
    expect(lines.some((line) => line.includes('dup_k_uidx_ccnew') && line.includes('DROP INDEX'))).toBe(true);

    await client.query('DROP INDEX dup_k_uidx');
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log }),
    ).resolves.toHaveProperty('deferred', []);
  });

  it('a _ccnew leftover is one line per run if nothing changed after applying', async () => {
    const client = await connect();
    await client.query('CREATE TABLE dup (k integer)');
    await client.query('INSERT INTO dup VALUES (1), (1)');
    await client.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx_ccnew ON dup (k)').catch(() => undefined);
    const leftoverLines = (): string[] => lines.filter((line) => line.includes('dup_k_uidx_ccnew'));

    folder = writeMigrations([INIT]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log }),
    ).resolves.toHaveProperty('deferred', []);
    expect(leftoverLines()).toHaveLength(1);

    // Nothing to apply: the checks before and after see the same leftover; the line is the same, just one.
    lines.length = 0;
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log }),
    ).resolves.toHaveProperty('deferred', []);
    expect(leftoverLines()).toHaveLength(1);
    expect(lines).toContain('migrations applied');
  });

  it('a migration error carries the database cause, not only the statement text', async () => {
    folder = writeMigrations([
      {
        tag: '0000_bad',
        statements: ['CREATE TABLE t (id integer PRIMARY KEY)', 'INSERT INTO t VALUES (1), (1)'],
      },
    ]);
    const client = await connect();
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log }).catch(
      (e: unknown) => e as Error,
    );
    expect((failure as Error).message).toMatch(/Migrations not applied: duplicate key/);
    expect((failure as Error).message).toContain('detail: Key (id)=(1) already exists');
  });

  /**
   * The lock holder hung (a session of a crashed host): before, the second run waited
   * indefinitely and silently. Now there is a line with the holder in the log and a refusal at
   * the ceiling naming it.
   */
  it('the migration lock is taken longer than the ceiling: refusal with the holder, a line with it while waiting', async () => {
    folder = writeMigrations([INIT]);
    const holder = await connect();
    await holder.query('SELECT pg_advisory_lock(hashtext($1))', ['k']);
    const holderPid = (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const client = await connect();

    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      lockWaitMs: 600,
      lockPollMs: 100,
    }).catch((e: unknown) => e as Error);

    expect((failure as Error).message).toContain('held longer than 600 ms');
    expect((failure as Error).message).toContain(`pid ${holderPid}`);
    expect(
      lines.some(
        (line) => line.startsWith('waiting for migration lock "k"') && line.includes(`pid ${holderPid}`),
      ),
    ).toBe(true);
    // No tables created: the migrator did not start working without the lock.
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();
  });

  /**
   * A connection break in the middle of a migration: the session cleanup in finally (RESET, unlock)
   * fails too, and before, its "not queryable" error came out instead of
   * the migration failure cause (external audit 13.11.2026).
   */
  it('a connection break in the middle of a migration: the migration cause comes out, not the cleanup failure', async () => {
    folder = writeMigrations([{ tag: '0000_slow', statements: ['SELECT pg_sleep(5)'] }]);
    const client = await connect();
    client.on('error', () => undefined);
    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const admin = await connect();
    const killer = setTimeout(() => {
      void admin.query('SELECT pg_terminate_backend($1)', [pid]).catch(() => undefined);
    }, 800);

    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log })
      .catch((e: unknown) => e as Error)
      .finally(() => clearTimeout(killer));

    expect((failure as Error).message).toMatch(/^Migrations not applied: /);
    expect((failure as Error).message).not.toContain('not queryable');
  });

  it('cancellation while waiting for the lock: refusal with the cancellation reason at once, no migrations', async () => {
    folder = writeMigrations([INIT]);
    const holder = await connect();
    await holder.query("SELECT pg_advisory_lock(hashtext('k'))");
    const client = await connect();
    const controller = new AbortController();
    const reason = new Error('pod SIGTERM');
    setTimeout(() => controller.abort(reason), 300);

    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      lockPollMs: 60_000,
      signal: controller.signal,
    }).catch((e: unknown) => e);

    // lockPollMs = a minute: without an interruptible pause the refusal would come only at the jest timeout.
    expect(failure).toBeInstanceOf(MigrationRunError);
    expect((failure as MigrationRunError).cause).toBe(reason);
    expect((failure as MigrationRunError).outcome).toBe('interrupted');
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();
    expect(await advisoryLocks(client)).toBe(1); // only the holder's lock
  });

  it('an already cancelled signal: refusal before the lock and before any change', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const beforeMigrate = jest.fn(async () => undefined);
    await expect(
      runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: folder,
        log,
        signal: controller.signal,
        beforeMigrate,
      }),
    ).rejects.toThrow('cancelled');
    // Refusal BEFORE the lock: no checks, no hooks under it.
    expect(beforeMigrate).not.toHaveBeenCalled();
    expect(await advisoryLocks(client)).toBe(0);
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();
  });

  it('cancellation in beforeMigrate: migrations do not start, the lock is released', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    const controller = new AbortController();
    await expect(
      runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: folder,
        log,
        signal: controller.signal,
        beforeMigrate: async () => {
          controller.abort(new Error('job deadline'));
        },
      }),
    ).rejects.toThrow('job deadline');
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();
    expect(await advisoryLocks(client)).toBe(0);
  });

  it('64-bit key: a holder of the same key is visible and blocks, the lock is released afterwards', async () => {
    folder = writeMigrations([INIT]);
    const holder = await connect();
    await holder.query(`SELECT pg_advisory_lock(${LOCK_KEY_SQL.int8})`, ['k']);
    const holderPid = (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    const client = await connect();
    const options = {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      lockKeyHash: LOCK_KEY_HASH.int8,
      lockWaitMs: 400,
      lockPollMs: 100,
    };

    const failure = await runMigrations(client, options).catch((e: unknown) => e as Error);
    expect((failure as Error).message).toContain(`pid ${holderPid}`);

    await holder.query(`SELECT pg_advisory_unlock(${LOCK_KEY_SQL.int8})`, ['k']);
    await expect(runMigrations(client, options)).resolves.toHaveProperty('deferred', []);
    expect(await advisoryLocks(client)).toBe(0);
  });

  it('the 64-bit key differs from the 32-bit one of the same text: it is a different lock', async () => {
    const client = await connect();
    const keys = await client.query<{ a: string; b: string }>(
      `SELECT (${LOCK_KEY_SQL.hashtext})::text AS a, (${LOCK_KEY_SQL.int8})::text AS b`,
      ['k'],
    );
    expect(keys.rows[0]?.a).not.toBe(keys.rows[0]?.b);
    // Beyond 32 bits: otherwise the "64-bit" key would add nothing.
    const wide = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM generate_series(1, 50) g WHERE abs((${LOCK_KEY_SQL.int8.replaceAll('$1', "('k' || g)")})) > 2147483647`,
    );
    expect(Number(wide.rows[0]?.n)).toBeGreaterThan(40);
  });

  it('the migration journal is in the given schema and table', async () => {
    folder = writeMigrations([INIT, ADD_COLUMN]);
    const client = await connect();
    await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      migrationsSchema: 'svc_meta',
      migrationsTable: 'applied',
    });
    expect(Number((await client.query('SELECT count(*) AS n FROM svc_meta.applied')).rows[0].n)).toBe(2);
    expect(
      (await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS t")).rows[0].t,
    ).toBeNull();
  });

  describe('0.4.0: a migration outside a transaction, a lock not held by this session, 55P03 repeat, own schemas', () => {
    const BASE = 1_700_000_000_000;
    const TABLE = { tag: '0000_t', when: BASE, statements: ['CREATE TABLE big (id integer, name text)'] };
    const CONCURRENT = {
      tag: '0001_idx',
      when: BASE + 1000,
      statements: [
        `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS big_name_idx ON big (name)`,
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS big_id_idx ON big (id)',
      ],
    };
    const COLUMN = {
      tag: '0002_col',
      when: BASE + 2000,
      statements: ['ALTER TABLE big ADD COLUMN note text'],
    };
    const journalRows = async (client: Client) =>
      (
        await client.query<{ hash: string; created_at: string }>(
          'SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at',
        )
      ).rows;

    it('a marked migration runs outside a transaction: CONCURRENTLY passes, the journal has the same hashes as drizzle', async () => {
      folder = writeMigrations([TABLE, CONCURRENT, COLUMN]);
      const client = await connect();
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });

      const indexes = await client.query<{ name: string; valid: boolean }>(
        "SELECT c.relname AS name, i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE 'big_%' ORDER BY 1",
      );
      expect(indexes.rows).toEqual([
        { name: 'big_id_idx', valid: true },
        { name: 'big_name_idx', valid: true },
      ]);
      const columns = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'big' ORDER BY 1",
      );
      expect(columns.rows.map((row) => row.column_name)).toEqual(['id', 'name', 'note']);
      const expected = readMigrationFiles({ migrationsFolder: folder }).map((m) => ({
        hash: m.hash,
        created_at: String(m.folderMillis),
      }));
      expect(await journalRows(client)).toEqual(expected);
      // A repeat applies nothing and does not fail.
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      expect(await journalRows(client)).toHaveLength(3);
      expect(await advisoryLocks(client)).toBe(0);
    });

    it('control: without the mark the same migration fails, CONCURRENTLY is forbidden in a transaction', async () => {
      const unmarked = {
        ...CONCURRENT,
        statements: ['CREATE INDEX CONCURRENTLY big_name_idx ON big (name)'],
      };
      folder = writeMigrations([TABLE, unmarked]);
      const client = await connect();
      await expect(runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log })).rejects.toThrow(
        /transaction block/,
      );
    });

    it('a failure inside a marked one: the journal without it, the following ones not applied, the lock released', async () => {
      const broken = {
        ...CONCURRENT,
        statements: [`${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY nope ON missing (x)`],
      };
      folder = writeMigrations([TABLE, broken, COLUMN]);
      const client = await connect();
      // The table before it is applied and kept: the message names it instead of "Migrations not applied".
      await expect(runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log })).rejects.toThrow(
        /^Migration failed; applied by this run before it and kept: \S+\. relation "missing" does not exist/,
      );
      expect(await journalRows(client)).toHaveLength(1);
      const note = await client.query(
        "SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'big' AND column_name = 'note'",
      );
      expect(Number(note.rows[0].n)).toBe(0);
      expect(await advisoryLocks(client)).toBe(0);
    });

    it('the lock is taken not by this session (a pooler in transaction mode): refusal before the migrations', async () => {
      folder = writeMigrations([TABLE]);
      const client = await connect();
      const other = await connect();
      // Like a pooler: the check query goes to ANOTHER server connection.
      const pooled = new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return (text: unknown, values?: unknown[]) =>
              typeof text === 'string' && text.includes('pg_backend_pid()')
                ? other.query(text, values)
                : target.query(text as string, values);
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const [mine, theirs] = await Promise.all(
        [client, other].map(
          async (session) =>
            (await session.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid,
        ),
      );
      // The refusal names the server connection the lock stayed on and how to release it: through a real
      // pooler the unlock goes to some other connection, and the next deploy would wait for it.
      await expect(runMigrations(pooled, { lockKey: 'k', migrationsFolder: folder, log })).rejects.toThrow(
        `not by this session (backend pid ${theirs}; held by backend pid ${mine})`,
      );
      await expect(runMigrations(pooled, { lockKey: 'k', migrationsFolder: folder, log })).rejects.toThrow(
        `release it from a direct connection with SELECT pg_terminate_backend(${mine})`,
      );
      expect((await client.query("SELECT to_regclass('big') AS t")).rows[0].t).toBeNull();
      expect(await advisoryLocks(client)).toBe(0);
    });

    it('lockTimeoutRetry: another transaction released the table, the repeat applies; without the option, a refusal', async () => {
      folder = writeMigrations([TABLE]);
      const client = await connect();
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      removeFolder(folder);
      folder = writeMigrations([TABLE, COLUMN]);
      const holder = await connect();
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE big IN ACCESS SHARE MODE');
      const released = new Promise((resolve) => setTimeout(resolve, 500)).then(() =>
        holder.query('ROLLBACK'),
      );
      await runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: folder,
        log,
        lockTimeoutMs: 100,
        lockTimeoutRetry: { attempts: 20, backoffMs: 100 },
      });
      await released;
      expect(lines.some((line) => line.includes('attempt 1 of 20'))).toBe(true);
      const note = await client.query(
        "SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'big' AND column_name = 'note'",
      );
      expect(Number(note.rows[0].n)).toBe(1);
    });

    it('lockTimeoutRetry with wrong numbers: refusal before the lock', async () => {
      folder = writeMigrations([TABLE]);
      const client = await connect();
      await expect(
        runMigrations(client, {
          lockKey: 'k',
          migrationsFolder: folder,
          log,
          lockTimeoutRetry: { attempts: 0, backoffMs: 1 },
        }),
      ).rejects.toThrow('lockTimeoutRetry');
    });

    it('invalidIndexSchemas: an INVALID index in a third schema, refusal before the migrations', async () => {
      const client = await connect();
      await client.query('CREATE SCHEMA side');
      await client.query('CREATE TABLE side.dup (k integer)');
      await client.query('INSERT INTO side.dup VALUES (1), (1)');
      await client
        .query('CREATE UNIQUE INDEX CONCURRENTLY dup_side_uidx ON side.dup (k)')
        .catch(() => undefined);
      folder = writeMigrations([TABLE]);
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log }),
      ).resolves.toHaveProperty('deferred', []);
      removeFolder(folder);
      folder = writeMigrations([TABLE, COLUMN]);
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log, invalidIndexSchemas: ['side'] }),
      ).rejects.toThrow('dup_side_uidx');
    });
  });

  describe('a migration drizzle would skip silently', () => {
    const BASE = 1_700_000_000_000;
    const A = { tag: '0000_a', when: BASE, statements: ['CREATE TABLE a (id integer)'] };
    const B = { tag: '0001_b', when: BASE + 1000, statements: ['CREATE TABLE b (id integer)'] };
    const C = { tag: '0002_c', when: BASE + 2000, statements: ['CREATE TABLE c (id integer)'] };
    const tables = async (client: Client): Promise<string[]> =>
      (
        await client.query(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('a','b','c') ORDER BY 1",
        )
      ).rows.map((row) => row.tablename);

    it('the same migration with a timestamp newer than the applied one is applied', async () => {
      folder = writeMigrations([A, C]);
      const client = await connect();
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      removeFolder(folder);
      folder = writeMigrations([A, C, { ...B, when: BASE + 3000 }]);
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      expect(await tables(client)).toEqual(['a', 'b', 'c']);
    });

    it('an applied migration was edited: a log line, not a refusal', async () => {
      folder = writeMigrations([A, C]);
      const client = await connect();
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      removeFolder(folder);
      folder = writeMigrations([{ ...A, statements: ['CREATE TABLE a (id integer) -- edited the text'] }, C]);
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      expect(lines.some((line) => line.includes('edited') && line.includes('0000_a'))).toBe(true);
    });

    it('the first run on an empty database: no refusal, no journal yet', async () => {
      folder = writeMigrations([A, B, C]);
      const client = await connect();
      await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log });
      expect(await tables(client)).toEqual(['a', 'b', 'c']);
    });
  });

  it('statement ceiling: a long migration is refused, the session ceilings reset afterwards', async () => {
    folder = writeMigrations([{ tag: '0000_slow', statements: ['SELECT pg_sleep(3)'] }]);
    const client = await connect();
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      statementTimeoutMs: 200,
      idleInTransactionTimeoutMs: 5_000,
    }).catch((e: unknown) => e as Error);
    expect((failure as Error).message).toMatch(
      /^Migrations not applied: canceling statement due to statement timeout/,
    );
    expect((await client.query('SHOW statement_timeout')).rows[0].statement_timeout).toBe('0');
    expect(
      (await client.query('SHOW idle_in_transaction_session_timeout')).rows[0]
        .idle_in_transaction_session_timeout,
    ).toBe('0');
    expect(await advisoryLocks(client)).toBe(0);
  });

  it('the REINDEX hint has the schema and the quoted name', async () => {
    const client = await connect();
    await client.query('CREATE SCHEMA "my svc"');
    await client.query('CREATE TABLE "my svc".dup (k integer)');
    await client.query('INSERT INTO "my svc".dup VALUES (1), (1)');
    await client
      .query('CREATE UNIQUE INDEX CONCURRENTLY "dup ""q"" uidx" ON "my svc".dup (k)')
      .catch(() => undefined);
    folder = writeMigrations([INIT]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log, schema: 'my svc' }),
    ).rejects.toThrow('REINDEX INDEX CONCURRENTLY "my svc"."dup ""q"" uidx"');
  });

  const sessionState = async (client: Client): Promise<{ locks: number; lockTimeout: string }> => ({
    locks: await advisoryLocks(client),
    lockTimeout: (await client.query('SHOW lock_timeout')).rows[0].lock_timeout as string,
  });

  /**
   * The hook left the session in an aborted transaction (25P02): RESET and the lock release in
   * it failed, the failures were swallowed, and the session the caller keeps using
   * held the migration lock (the next deploy waited lockWaitMs for it) and
   * the lock_timeout ceiling (external audit 14.11.2026).
   */
  it('afterMigrate failed in an aborted transaction: its failure comes out, the lock released, the ceiling reset', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    const hookFailure = new Error('hook failed');
    const failure = await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      afterMigrate: async (c) => {
        await c.query('BEGIN');
        await c.query('SELECT 1/0').catch(() => undefined);
        throw hookFailure;
      },
    }).then(
      () => undefined,
      (error: unknown) => error as MigrationRunError,
    );
    expect(failure?.cause).toBe(hookFailure);
    // The steps are applied and recorded: a failure after them is "failed" with the steps listed, not "refused".
    expect([failure?.outcome, failure?.applied.length]).toEqual(['failed', 1]);
    expect(await sessionState(client)).toEqual({ locks: 0, lockTimeout: '0' });
  });

  it('afterMigrate swallowed a failure in its own transaction: refusal with the cause, the lock released', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    await expect(
      runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: folder,
        log,
        afterMigrate: async (c) => {
          await c.query('BEGIN');
          await c.query('SELECT 1/0').catch(() => undefined);
        },
      }),
    ).rejects.toThrow('afterMigrate left an aborted transaction');
    expect(await sessionState(client)).toEqual({ locks: 0, lockTimeout: '0' });
    // The migrations themselves are applied: the refusal is about the hook.
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBe('items');
  });

  /**
   * The hook did not finish its transaction: RESET ran inside it and was rolled back together with it
   * (the ceiling stayed on the session), and the hook's work was lost when the connection
   * closed, with "migrations applied" in the deploy log.
   */
  it('afterMigrate did not finish its transaction: refusal, the transaction rolled back, no ceiling left', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    await expect(
      runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: folder,
        log,
        afterMigrate: async (c) => {
          await c.query('BEGIN');
          await c.query('CREATE TABLE hook_side (x integer)');
        },
      }),
    ).rejects.toThrow('afterMigrate left an unfinished transaction');
    // No transaction: the caller's ROLLBACK cancels nothing.
    await client.query('ROLLBACK');
    expect(await sessionState(client)).toEqual({ locks: 0, lockTimeout: '0' });
    expect((await client.query("SELECT to_regclass('hook_side') AS t")).rows[0].t).toBeNull();
  });

  it('RESET failed without an original error: its failure comes out, but the lock is released anyway', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    const resetFailure = new Error('RESET did not pass');
    const original = client.query.bind(client) as (...args: unknown[]) => unknown;
    // biome-ignore lint/suspicious/noExplicitAny: replacing an overloaded driver method
    (client as any).query = (...args: unknown[]): unknown =>
      typeof args[0] === 'string' && args[0].startsWith('RESET ')
        ? Promise.reject(resetFailure)
        : original(...args);
    const failure = await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log }).then(
      () => undefined,
      (error: unknown) => error as MigrationRunError,
    );
    expect(failure?.cause).toBe(resetFailure);
    expect(await advisoryLocks(client)).toBe(0);
  });

  /**
   * `schema` does not move the journal and will not: for those who have already
   * set it, moving would change the journal, and drizzle would apply all migrations again.
   * Instead there is a line in the deploy log.
   */
  it('schema set without migrationsSchema: the journal stays where it was, a log line about it', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    await client.query('CREATE SCHEMA billing');
    await runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log, schema: 'billing' });
    const journal = await client.query(
      "SELECT table_schema FROM information_schema.tables WHERE table_name = '__drizzle_migrations'",
    );
    expect(journal.rows.map((row) => row.table_schema)).toEqual(['drizzle']);
    expect(
      lines.some((line) => line.startsWith('schema billing, but the migration journal is drizzle.')),
    ).toBe(true);

    lines.length = 0;
    await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      schema: 'billing',
      migrationsSchema: 'drizzle',
    });
    expect(lines.some((line) => line.includes('migration journal'))).toBe(false);
  });

  it.each([
    [{ lockKey: 'k ' }, 'leading or trailing spaces'],
    [{ lockWaitMs: 0 }, 'lockWaitMs'],
    [{ statementTimeoutMs: 0 }, 'statement_timeout'],
    [{ idleInTransactionTimeoutMs: 1.5 }, 'idle_in_transaction_session_timeout'],
    [{ migrationsTable: ' ' }, 'migrationsTable'],
    [{ lockKeyHash: 'md5' as never }, 'lockKeyHash'],
    // setTimeout turns them into 1 ms: waiting for the lock becomes database queries without a pause.
    [{ lockPollMs: 0 }, 'lockPollMs'],
    [{ lockPollMs: -100 }, 'lockPollMs'],
    [{ lockPollMs: Number.NaN }, 'lockPollMs'],
    [{ lockPollMs: TIMER_LIMIT.MAX_DELAY_MS + 1 }, 'lockPollMs'],
    // Above int4 Postgres answers 22023 already under the lock: the refusal must come earlier.
    [{ lockTimeoutMs: POSTGRES_LIMIT.MAX_TIMEOUT_MS + 1 }, 'at most'],
    [{ statementTimeoutMs: POSTGRES_LIMIT.MAX_TIMEOUT_MS + 1 }, 'at most'],
    [{ idleInTransactionTimeoutMs: Number.MAX_SAFE_INTEGER }, 'at most'],
  ])('%p is refused before contacting the database', async (extra, reason) => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log, ...extra }),
    ).rejects.toThrow(reason);
  });

  it('session ceilings exactly at the int4 limit are accepted and reset afterwards', async () => {
    folder = writeMigrations([INIT]);
    const client = await connect();
    await runMigrations(client, {
      lockKey: 'k',
      migrationsFolder: folder,
      log,
      lockTimeoutMs: POSTGRES_LIMIT.MAX_TIMEOUT_MS,
      statementTimeoutMs: POSTGRES_LIMIT.MAX_TIMEOUT_MS,
    });
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBe('items');
    expect(await sessionState(client)).toEqual({ locks: 0, lockTimeout: '0' });
  });

  /**
   * Only a journal in its own schema was set: only `public` was checked, and
   * an INVALID index in the service schema slipped through (external audit 14.11.2026).
   */
  it('an INVALID index in the journal schema (migrationsSchema): refusal before the migrations', async () => {
    const client = await connect();
    await client.query('CREATE SCHEMA billing');
    await client.query('CREATE TABLE billing.dup (k integer)');
    await client.query('INSERT INTO billing.dup VALUES (1), (1)');
    await client
      .query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON billing.dup (k)')
      .catch(() => undefined);
    folder = writeMigrations([INIT]);
    await expect(
      runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log, migrationsSchema: 'billing' }),
    ).rejects.toThrow('INVALID indexes in schema billing');
    expect((await client.query("SELECT to_regclass('items') AS t")).rows[0].t).toBeNull();
    expect(await advisoryLocks(client)).toBe(0);
  });

  it.each([0, -1, 1.5])(
    'lockTimeoutMs=%p is refused: 0 in Postgres means "wait forever"',
    async (lockTimeoutMs) => {
      folder = writeMigrations([INIT]);
      const client = await connect();
      await expect(
        runMigrations(client, { lockKey: 'k', migrationsFolder: folder, log, lockTimeoutMs }),
      ).rejects.toThrow('lockTimeoutMs');
    },
  );
});

describe('connectWithRetry', () => {
  it.each([
    [Number.NaN, 100, 'deadlineMs'],
    [Number.POSITIVE_INFINITY, 100, 'deadlineMs'],
    [0, 100, 'deadlineMs'],
    [TIMER_LIMIT.MAX_DELAY_MS + 1, 100, 'deadlineMs'],
    [600, Number.NaN, 'intervalMs'],
    [600, -1, 'intervalMs'],
  ])('deadline %p, interval %p: refusal before the first attempt', async (deadlineMs, intervalMs, reason) => {
    // NaN made the comparison with the deadline always false: retries would go on forever.
    const log = jest.fn();
    await expect(
      connectWithRetry({ host: '127.0.0.1', port: 1 }, deadlineMs, intervalMs, log),
    ).rejects.toThrow(reason);
    expect(log).not.toHaveBeenCalled();
  });

  it('an unreachable database: refusal at the deadline with the number of attempts and the cause', async () => {
    const log = jest.fn();
    await expect(
      connectWithRetry({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 200 }, 600, 150, log),
    ).rejects.toThrow(/Database unreachable within 600 ms \(\d+ attempts\)/);
    expect(log.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  /**
   * The server accepts TCP and stays silent (like a host behind a security group that drops
   * replies): without a per-attempt ceiling ONE connection would wait until the OS TCP
   * timeout: minutes on top of the deadline.
   */
  describe('a silent server', () => {
    let server: Server;
    let port = 0;
    const sockets: Socket[] = [];
    beforeAll(async () => {
      server = createServer((socket) => {
        sockets.push(socket);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as { port: number }).port;
    });
    afterAll(async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => server.close(resolve));
    });

    const within = <T>(ms: number, work: Promise<T>): Promise<T> =>
      Promise.race([
        work,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`longer than ${ms} ms`)), ms).unref(),
        ),
      ]);

    it('an attempt is no longer than what is left until the deadline', async () => {
      await expect(
        within(
          5_000,
          connectWithRetry({ host: '127.0.0.1', port }, 700, 100, () => undefined),
        ),
      ).rejects.toThrow(/Database unreachable within 700 ms/);
    });

    it('the caller ceiling smaller than the remainder: it applies', async () => {
      const log = jest.fn();
      await expect(
        within(
          5_000,
          connectWithRetry({ host: '127.0.0.1', port, connectionTimeoutMillis: 150 }, 1_200, 50, log),
        ),
      ).rejects.toThrow(/Database unreachable/);
      // 150 ms per attempt with a 1.2 s deadline: several attempts, not one until the deadline.
      expect(log.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('cancellation interrupts the pause between attempts', async () => {
      const controller = new AbortController();
      const reason = new Error('shutdown');
      setTimeout(() => controller.abort(reason), 400);
      await expect(
        within(
          3_000,
          connectWithRetry(
            { host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 },
            60_000,
            30_000,
            () => undefined,
            {
              signal: controller.signal,
            },
          ),
        ),
      ).rejects.toBe(reason);
    });
  });
});

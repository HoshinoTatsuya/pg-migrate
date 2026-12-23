import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Ajv from 'ajv';

import { DRIZZLE_LINE } from '../constants/drizzle-line.constant';
import { cliHarness } from '../testing/cli-harness';
import { TEST_DRIZZLE_LINE } from '../testing/drizzle-line';
import { migrationNames } from '../testing/migration-names';
import { removeFolder, writeMigrations } from '../testing/test-database';
import { waitUntil } from '../testing/wait-until';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..');
const SCHEMA = JSON.parse(readFileSync(join(ROOT, 'schema', 'pg-migrate-report.v1.schema.json'), 'utf8'));
const validate = new Ajv({ allErrors: true, strict: false }).compile(SCHEMA);
const V1 = TEST_DRIZZLE_LINE === DRIZZLE_LINE.v1;

jest.setTimeout(90_000);

/**
 * The built CLI, installed in a project, against a real Postgres. Every run is checked for the password token
 * (cliHarness); every JSON document is checked against the shipped JSON Schema.
 */
describeDb('pg-migrate CLI [needs PG_TEST_URL, the built dist]', () => {
  const cli = cliHarness(adminUrl);
  const { state } = cli;
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) {
      removeFolder(folder);
    }
  });
  const folderOf = (migrations: Parameters<typeof writeMigrations>[0]): string => {
    const folder = writeMigrations(migrations);
    folders.push(folder);
    return folder;
  };
  const valid = (report: unknown): void => {
    const ok = validate(report);
    expect({ ok, errors: validate.errors ?? null }).toEqual({ ok: true, errors: null });
  };
  const journalRows = async (): Promise<number> => {
    const rows = await cli.query(
      "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'drizzle' AND tablename = '__drizzle_migrations'",
    );
    if (rows[0]?.n === 0) {
      return 0;
    }
    return (await cli.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))[0]?.n as number;
  };
  const THREE = [
    {
      tag: '0000_items',
      statements: [
        'CREATE TABLE items (id serial PRIMARY KEY, status text)',
        'INSERT INTO items (status) SELECT NULL FROM generate_series(1, 25)',
      ],
    },
    {
      tag: '0001_items_status_idx',
      statements: [
        '-- pg-migrate:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS items_status_idx ON items (status)',
      ],
    },
    {
      tag: '0002_backfill',
      statements: [
        "-- pg-migrate:batched batch=10 pause=0\nUPDATE items SET status = 'new' WHERE id IN (SELECT id FROM items WHERE status IS NULL ORDER BY id LIMIT $1)",
      ],
    },
  ];

  describe('the schema validator is not vacuous', () => {
    it('a document without outcome, or with a wrong schemaVersion, fails validation', () => {
      const good = {
        schemaVersion: 1,
        tool: 'pg-migrate',
        toolVersion: '0',
        command: 'migrate',
        outcome: 'applied',
        exitCode: 0,
        changed: true,
        startedAt: 'x',
        durationMs: 1,
        connection: null,
        drizzle: null,
        folder: null,
        signal: null,
        error: null,
      };
      expect(validate(good)).toBe(true);
      const { outcome: _dropped, ...withoutOutcome } = good;
      expect(validate(withoutOutcome)).toBe(false);
      expect(validate({ ...good, schemaVersion: 2 })).toBe(false);
    });
  });

  describe('migrate', () => {
    it('applies three steps (transaction, no-transaction, batched); --json-file equals stdout; again: up-to-date', async () => {
      const folder = folderOf(THREE);
      const file = join(state.project, 'report.json');
      const first = await cli.run(
        ['migrate', '--folder', folder, '--lock-key', 'spec', '--json', '--json-file', file],
        {
          files: [file],
        },
      );
      expect(first.code).toBe(0);
      valid(first.report);
      expect(readFileSync(file, 'utf8')).toBe(first.stdout);
      expect(first.report.outcome).toBe('applied');
      expect(first.report.changed).toBe(true);
      expect(first.report.applied.map((step) => [step.tags, step.kind])).toEqual([
        [[migrationNames.of('0000_items')], 'transaction'],
        [[migrationNames.of('0001_items_status_idx')], 'no-transaction'],
        [[migrationNames.of('0002_backfill')], 'batched'],
      ]);
      expect(first.report.applied[2]?.rows).toBe(25);
      expect(first.report.connection).toEqual({
        host: new URL(adminUrl as string).hostname,
        port: Number(new URL(adminUrl as string).port || 5432),
        database: state.database,
        user: state.role,
        source: 'DATABASE_URL',
      });
      expect(first.report.drizzle).toEqual(
        expect.objectContaining({ line: V1 ? '1' : '0.45', from: 'project' }),
      );
      expect(await journalRows()).toBe(3);
      expect((await cli.query("SELECT count(*)::int AS n FROM items WHERE status = 'new'"))[0]?.n).toBe(25);

      const again = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec', '--format', 'json']);
      expect([again.code, again.report.outcome, again.report.changed, again.report.applied]).toEqual([
        0,
        'up-to-date',
        false,
        [],
      ]);
      valid(again.report);
    });

    it('a reader that closes the pipe (| head -1) neither stops the migration in the middle nor changes the exit code', async () => {
      const folder = folderOf([
        ...THREE.slice(0, 1),
        // Its line on stderr is written after the pipe is closed, and before the last migration.
        { tag: '0001_wait', statements: ['-- pg-migrate:no-transaction\nSELECT pg_sleep(1)'] },
        { tag: '0002_last', statements: ['CREATE TABLE last (id integer)'] },
      ]);
      const run = cli.start(['migrate', '--folder', folder, '--lock-key', 'spec', '--json']);
      await waitUntil('the connected line', async () => run.output.stderr.includes('connected to'));
      run.child.stderr?.destroy();
      run.child.stdout?.destroy();
      expect((await run.done).code).toBe(0);
      expect(await journalRows()).toBe(3);
      expect(await cli.query("SELECT to_regclass('last') IS NOT NULL AS there")).toEqual([{ there: true }]);
    });

    it('text mode: the summary on stdout, progress on stderr', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      const result = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec']);
      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/^applied 1 step\(s\) in [0-9.]+ s:\n {2}\S+ \(transaction, \d+ ms\)\n$/);
      expect(result.stderr).toContain(`connected to `);
      expect(result.stderr).toContain(`/${state.database} as ${state.role} (DATABASE_URL)`);
    });

    it('--log-format json: every stderr line is a JSON object with ts, level, tool, msg', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      const result = await cli.run([
        'migrate',
        '--folder',
        folder,
        '--lock-key',
        'spec',
        '--log-format',
        'json',
      ]);
      expect(result.code).toBe(0);
      const lines = result.stderr.trim().split('\n');
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) {
        expect(Object.keys(JSON.parse(line))).toEqual(['ts', 'level', 'tool', 'msg']);
      }
    });

    it('a URL without the password plus PGPASSWORD connects', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      const result = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec', '--json'], {
        env: { DATABASE_URL: state.urlWithoutPassword, PGPASSWORD: state.password },
      });
      expect([result.code, result.report.outcome]).toEqual([0, 'applied']);
    });

    it('--url-env names another variable; --pg-env reads the libpq variables', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      const named = await cli.run(
        ['migrate', '--folder', folder, '--lock-key', 'spec', '--json', '--url-env', 'APP_DB'],
        {
          env: { APP_DB: state.url },
        },
      );
      expect([named.code, named.report.connection?.source]).toEqual([0, 'APP_DB']);
      const url = new URL(adminUrl as string);
      const pgEnv = await cli.run(
        ['migrate', '--folder', folder, '--lock-key', 'spec', '--json', '--pg-env'],
        {
          env: {
            PGHOST: url.hostname,
            PGPORT: url.port || '5432',
            PGUSER: state.role,
            PGPASSWORD: state.password,
            PGDATABASE: state.database,
          },
        },
      );
      expect([pgEnv.code, pgEnv.report.outcome, pgEnv.report.connection?.source]).toEqual([
        0,
        'up-to-date',
        'pg-env',
      ]);
    });

    it('the lock held by another session: exit 4 with the holder, nothing applied', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      const holder = cli.query("SELECT pg_advisory_lock(hashtext('spec')), pg_sleep(8)");
      await waitUntil('the holder takes the lock', async () => {
        const rows = await cli.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        );
        return rows[0]?.n === 1;
      });
      const holderPid = (
        await cli.query(
          "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        )
      )[0]?.pid;
      const result = await cli.run([
        'migrate',
        '--folder',
        folder,
        '--lock-key',
        'spec',
        '--lock-wait-ms',
        '1500',
        '--lock-poll-ms',
        '200',
        '--json',
      ]);
      expect([result.code, result.report.outcome, result.report.changed]).toEqual([
        4,
        'lock-wait-exceeded',
        false,
      ]);
      expect(result.report.error?.message).toContain(`pid ${holderPid}`);
      valid(result.report);
      expect(await journalRows()).toBe(0);
      await holder;
    });

    it('an INVALID index: exit 5, reason invalid-index, the journal untouched', async () => {
      await cli.query('CREATE TABLE dup (k integer)');
      await cli.query('INSERT INTO dup VALUES (1), (1)');
      await cli.query('CREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)').catch(() => undefined);
      const folder = folderOf(THREE.slice(0, 1));
      const result = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec', '--json']);
      expect([
        result.code,
        result.report.outcome,
        result.report.error?.reason,
        result.report.changed,
      ]).toEqual([5, 'refused', 'invalid-index', false]);
      valid(result.report);
      expect(await journalRows()).toBe(0);
    });

    it(
      V1
        ? 'drizzle-orm 1.x: a migration older than the last applied one: exit 5 out-of-order; 0 with --allow-out-of-order'
        : 'drizzle-orm 0.45: a migration older than the last applied one: exit 5 skipped',
      async () => {
        const newer = {
          tag: '0001_newer',
          when: 1_700_000_100_000,
          statements: ['CREATE TABLE newer (id integer)'],
        };
        const older = {
          tag: '0000_older',
          when: 1_700_000_000_000,
          statements: ['CREATE TABLE older (id integer)'],
        };
        const first = await cli.run([
          'migrate',
          '--folder',
          folderOf([newer]),
          '--lock-key',
          'spec',
          '--json',
        ]);
        expect(first.code).toBe(0);
        const both = folderOf([older, newer]);
        const refused = await cli.run(['migrate', '--folder', both, '--lock-key', 'spec', '--json']);
        expect([refused.code, refused.report.outcome, refused.report.error?.reason]).toEqual([
          5,
          'refused',
          V1 ? 'out-of-order' : 'skipped',
        ]);
        valid(refused.report);
        if (V1) {
          const allowed = await cli.run([
            'migrate',
            '--folder',
            both,
            '--lock-key',
            'spec',
            '--json',
            '--allow-out-of-order',
          ]);
          expect([allowed.code, allowed.report.outcome]).toEqual([0, 'applied']);
        }
      },
    );

    it('a folder of the other drizzle line: exit 5, reason folder', async () => {
      const other = mkdtempSync(join(tmpdir(), 'pg-migrate-cli-other-'));
      folders.push(other);
      if (V1) {
        mkdirSync(join(other, 'meta'));
        writeFileSync(
          join(other, 'meta', '_journal.json'),
          JSON.stringify({
            version: '7',
            dialect: 'postgresql',
            entries: [{ idx: 0, version: '7', when: 1, tag: '0000_a', breakpoints: true }],
          }),
        );
        writeFileSync(join(other, '0000_a.sql'), 'SELECT 1');
      } else {
        mkdirSync(join(other, '20260101000000_a'));
        writeFileSync(join(other, '20260101000000_a', 'migration.sql'), 'SELECT 1');
      }
      const result = await cli.run(['migrate', '--folder', other, '--lock-key', 'spec', '--json']);
      expect([result.code, result.report.outcome, result.report.error?.reason]).toEqual([
        5,
        'refused',
        'folder',
      ]);
    });

    it('the 2nd of 3 migrations fails (--transaction-per-migration): exit 6, applied = the 1st, the failed step named', async () => {
      const folder = folderOf([
        { tag: '0000_a', statements: ['CREATE TABLE a (id integer PRIMARY KEY)'] },
        { tag: '0001_b', statements: ['INSERT INTO a VALUES (1), (1)'] },
        { tag: '0002_c', statements: ['CREATE TABLE c (id integer)'] },
      ]);
      const result = await cli.run([
        'migrate',
        '--folder',
        folder,
        '--lock-key',
        'spec',
        '--transaction-per-migration',
        '--json',
      ]);
      expect([result.code, result.report.outcome, result.report.changed]).toEqual([6, 'failed', true]);
      expect(result.report.applied.map((step) => step.tags)).toEqual([[migrationNames.of('0000_a')]]);
      expect(result.report.failedStep).toEqual({
        tags: [migrationNames.of('0001_b')],
        kind: 'transaction',
        failedTag: migrationNames.of('0001_b'),
        leftInvalidIndexes: [],
      });
      expect(result.report.error?.sqlState).toBe('23505');
      // The 1st is applied and kept: the message does not say "Migrations not applied".
      expect(result.report.error?.message).toMatch(
        new RegExp(
          `^Migration failed; applied by this run before it and kept: ${migrationNames.of('0000_a')}\\. `,
        ),
      );
      valid(result.report);
      expect(await journalRows()).toBe(1);
    });

    it('one transaction for all migrations (the default): the failed one is named among the rolled-back step', async () => {
      const folder = folderOf([
        { tag: '0000_a', statements: ['CREATE TABLE a (id integer PRIMARY KEY)'] },
        { tag: '0001_b', statements: ['CREATE TABLE b (id integer)', 'SELECT 1/0'] },
        { tag: '0002_c', statements: ['CREATE TABLE c (id integer)'] },
      ]);
      const result = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec', '--json']);
      expect([result.code, result.report.outcome, result.report.changed, result.report.applied]).toEqual([
        6,
        'failed',
        false,
        [],
      ]);
      expect(result.report.failedStep).toEqual({
        tags: ['0000_a', '0001_b', '0002_c'].map((tag) => migrationNames.of(tag)),
        kind: 'transaction',
        failedTag: migrationNames.of('0001_b'),
        leftInvalidIndexes: [],
      });
      expect(result.report.error?.message).toContain(
        `migration: ${migrationNames.of('0001_b')} (in one transaction with ${migrationNames.of('0000_a')}, ${migrationNames.of('0002_c')}: all of them rolled back)`,
      );
      expect(result.report.error?.message).toMatch(/^Migrations not applied: /);
      valid(result.report);
      expect(await journalRows()).toBe(0);
    });

    it('a no-transaction step that fails first in its run and leaves an INVALID index: exit 6, changed, the index listed', async () => {
      const table = {
        tag: '0000_dup',
        statements: ['CREATE TABLE dup (k integer)', 'INSERT INTO dup VALUES (1), (1)'],
      };
      expect((await cli.run(['migrate', '--folder', folderOf([table]), '--lock-key', 'spec'])).code).toBe(0);
      const folder = folderOf([
        table,
        {
          tag: '0001_dup_uidx',
          statements: [
            '-- pg-migrate:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY dup_k_uidx ON dup (k)',
          ],
        },
      ]);
      const result = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec', '--json']);
      expect([result.code, result.report.outcome, result.report.applied, result.report.changed]).toEqual([
        6,
        'failed',
        [],
        true,
      ]);
      expect(result.report.failedStep).toEqual({
        tags: [migrationNames.of('0001_dup_uidx')],
        kind: 'no-transaction',
        failedTag: migrationNames.of('0001_dup_uidx'),
        leftInvalidIndexes: [
          expect.objectContaining({ schema: 'public', index: 'dup_k_uidx', table: 'dup' }),
        ],
      });
      valid(result.report);
    });

    it('the server terminates the migrator during a step: exit 7, changed unknown', async () => {
      const folder = folderOf([{ tag: '0000_slow', statements: ['SELECT pg_sleep(20)'] }]);
      const run = cli.start(['migrate', '--folder', folder, '--lock-key', 'spec', '--json']);
      await waitUntil(
        'the migrator runs pg_sleep',
        async () =>
          (
            await cli.query(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pg-migrate' AND query LIKE '%pg_sleep(20)%' AND state = 'active'",
            )
          )[0]?.n === 1,
        20_000,
      );
      await cli.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pg-migrate' AND query LIKE '%pg_sleep(20)%'",
      );
      const result = await run.done;
      expect([result.code, result.report.outcome, result.report.changed]).toEqual([7, 'unknown', null]);
      expect(result.report.failedStep?.tags).toEqual([migrationNames.of('0000_slow')]);
      valid(result.report);
    });

    it('SIGTERM during a step: the step finishes, the next does not start (exit 8); a second SIGTERM: exit 7', async () => {
      const slowFirst = [
        { tag: '0000_slow', statements: ['SELECT pg_sleep(2)', 'CREATE TABLE first_t (id integer)'] },
        { tag: '0001_next', statements: ['CREATE TABLE next_t (id integer)'] },
      ];
      const waitForSleep = () =>
        waitUntil(
          'the migrator runs pg_sleep',
          async () =>
            (
              await cli.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pg-migrate' AND query LIKE '%pg_sleep(%' AND state = 'active'",
              )
            )[0]?.n === 1,
          20_000,
        );
      const once = cli.start([
        'migrate',
        '--folder',
        folderOf(slowFirst),
        '--lock-key',
        'spec',
        '--transaction-per-migration',
        '--json',
      ]);
      await waitForSleep();
      once.child.kill('SIGTERM');
      const stopped = await once.done;
      expect([stopped.code, stopped.report.outcome, stopped.report.signal, stopped.report.changed]).toEqual([
        8,
        'interrupted',
        'SIGTERM',
        true,
      ]);
      expect(stopped.report.applied.map((step) => step.tags)).toEqual([[migrationNames.of('0000_slow')]]);
      valid(stopped.report);
      expect(await journalRows()).toBe(1);
      expect((await cli.query("SELECT to_regclass('next_t')::text AS t"))[0]?.t).toBeNull();

      const twice = cli.start([
        'migrate',
        '--folder',
        // The same folder plus a slower one: a folder of only the new migration would be refused (skipped).
        folderOf([...slowFirst, { tag: '0002_slower', statements: ['SELECT pg_sleep(20)'] }]),
        '--lock-key',
        'spec',
        '--json',
      ]);
      await waitForSleep();
      twice.child.kill('SIGTERM');
      await waitUntil('the first signal is reported', async () =>
        twice.output.stderr.includes('SIGTERM received'),
      );
      twice.child.kill('SIGTERM');
      const aborted = await twice.done;
      expect([aborted.code, aborted.report.outcome, aborted.report.changed]).toEqual([7, 'unknown', null]);
      valid(aborted.report);
      // At the moment the CLI has exited the server no longer runs the statement: the session was terminated
      // from a second connection, so the transaction is rolled back and the migration lock is free for a rerun
      // (closing the socket alone would leave pg_sleep(20) running, the lock held: a rerun would get exit 4).
      expect(aborted.stderr).toContain('was terminated: its transaction is rolled back');
      expect(
        await cli.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND query LIKE '%pg_sleep(20)%' AND pid <> pg_backend_pid()",
        ),
      ).toEqual([{ n: 0 }]);
      expect(
        await cli.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        ),
      ).toEqual([{ n: 0 }]);
    });

    it('a signal during the last step: nothing is left to stop, exit 0 with the signal in the report', async () => {
      const run = cli.start([
        'migrate',
        '--folder',
        folderOf([
          { tag: '0000_last', statements: ['SELECT pg_sleep(2)', 'CREATE TABLE last_t (id integer)'] },
        ]),
        '--lock-key',
        'spec',
        '--json',
      ]);
      await waitUntil(
        'the migrator runs pg_sleep',
        async () =>
          (
            await cli.query(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pg-migrate' AND query LIKE '%pg_sleep(2)%' AND state = 'active'",
            )
          )[0]?.n === 1,
        20_000,
      );
      run.child.kill('SIGINT');
      const result = await run.done;
      expect([result.code, result.report.outcome, result.report.signal, result.report.changed]).toEqual([
        0,
        'applied',
        'SIGINT',
        true,
      ]);
      expect(result.stderr).toContain('nothing was left to stop');
      valid(result.report);
    });

    it('SIGTERM while waiting for the lock: exit 8 at once, nothing changed', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      const holder = cli.query("SELECT pg_advisory_lock(hashtext('spec')), pg_sleep(6)");
      await waitUntil('the holder takes the lock', async () => {
        const rows = await cli.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        );
        return rows[0]?.n === 1;
      });
      const run = cli.start([
        'migrate',
        '--folder',
        folder,
        '--lock-key',
        'spec',
        '--lock-poll-ms',
        '60000',
        '--json',
      ]);
      await waitUntil(
        'the migrator waits for the lock',
        async () => run.output.stderr.includes('waiting for migration lock'),
        20_000,
      );
      run.child.kill('SIGTERM');
      const result = await run.done;
      expect([result.code, result.report.outcome, result.report.changed, result.report.signal]).toEqual([
        8,
        'interrupted',
        false,
        'SIGTERM',
      ]);
      await holder;
    });

    it('a server error that echoes the password (a failing statement) is scrubbed on stderr and in the report', async () => {
      // A secret can reach the output through text the CLI does not control: here the server quotes a value equal
      // to the password. The harness fails the run if the token survives anywhere.
      const folder = folderOf([
        { tag: '0000_echo', statements: [`SELECT $q$${state.password}$q$::integer`] },
      ]);
      const file = join(state.project, 'echo.json');
      const result = await cli.run(
        ['migrate', '--folder', folder, '--lock-key', 'spec', '--json', '--json-file', file],
        {
          files: [file],
        },
      );
      expect([result.code, result.report.outcome]).toEqual([6, 'failed']);
      expect(result.report.error?.message).toContain('invalid input syntax for type integer: "***"');
    });

    it('--debug on a failure: a stack trace, still no password', async () => {
      const folder = folderOf([{ tag: '0000_bad', statements: ['SELECT 1/0'] }]);
      const result = await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec', '--debug']);
      expect(result.code).toBe(6);
      expect(result.stderr).toMatch(/\n\s+at /);
    });
  });

  describe('connecting', () => {
    const folderArgs = () => [
      'migrate',
      '--folder',
      folderOf(THREE.slice(0, 1)),
      '--lock-key',
      'spec',
      '--json',
    ];

    it.each([
      [
        'the password in the URL',
        () => ({
          DATABASE_URL: `${state.url.replace(/\/[^/]*$/, '')}/${encodeURIComponent(state.password)}`,
        }),
      ],
      [
        'the password in PGPASSWORD',
        () => ({
          DATABASE_URL: `${state.urlWithoutPassword.replace(/\/[^/]*$/, '')}/${encodeURIComponent(state.password)}`,
          PGPASSWORD: state.password,
        }),
      ],
    ])(
      '--log-format json and a server that repeats the password (%s): every line scrubbed before serialising',
      async (_label, env) => {
        // The database is named like the password: the server quotes it in "database ... does not exist". The
        // password has `"` and `\`, which JSON escapes; the harness fails the run if the token survives.
        const result = await cli.run(
          ['migrate', '--folder', folderOf(THREE.slice(0, 1)), '--lock-key', 'spec', '--log-format', 'json'],
          { env: env() },
        );
        expect(result.code).toBe(3);
        const lines = result.stderr
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { msg: string });
        expect(lines.some((line) => line.msg.includes('database "***" does not exist'))).toBe(true);
      },
    );

    it('a wrong password: exit 3, auth, one attempt (not retried)', async () => {
      const wrong = state.url.replace(state.token, 'ffffffffffffffff');
      const result = await cli.run([...folderArgs(), '--connect-timeout-ms', '20000'], {
        env: { DATABASE_URL: wrong },
      });
      expect([result.code, result.report.outcome, result.report.error?.reason]).toEqual([
        3,
        'connect-failed',
        'auth',
      ]);
      expect(result.stderr).not.toContain('database not answering yet');
      expect(result.report.error?.message).toContain('(attempt 1, not retried)');
      expect(result.stdout + result.stderr).not.toContain('ffffffffffffffff');
      valid(result.report);
    });

    it('no password at all: exit 3, auth, one attempt (retrying gets the same answer)', async () => {
      const url = new URL(state.url);
      url.password = '';
      const result = await cli.run([...folderArgs(), '--connect-timeout-ms', '20000'], {
        env: { DATABASE_URL: url.toString() },
      });
      expect([result.code, result.report.error?.reason]).toEqual([3, 'auth']);
      expect(result.report.error?.message).toContain('(attempt 1, not retried)');
      expect(result.report.error?.hint).toContain('PGPASSWORD is unset or empty');
    });

    it('the report names the host the driver connected to: ?host= wins over the host of the URL', async () => {
      const url = new URL(state.url);
      const { hostname, port } = url;
      url.hostname = 'db.example.invalid';
      url.port = '1';
      url.searchParams.set('host', hostname);
      url.searchParams.set('port', port);
      const result = await cli.run(folderArgs(), { env: { DATABASE_URL: url.toString() } });
      expect(result.report.connection).toMatchObject({ host: hostname, port: Number(port) });
      expect(result.stderr).not.toContain('example.invalid');
    });

    it('a missing database: exit 3, database-missing, not retried', async () => {
      const missing = state.url.replace(`/${state.database}`, '/no_such_database_here');
      const result = await cli.run(folderArgs(), { env: { DATABASE_URL: missing } });
      expect([result.code, result.report.error?.reason]).toEqual([3, 'database-missing']);
      expect(result.stderr).not.toContain('database not answering yet');
    });

    it('nothing listens on the port: exit 3, refused, retried until the deadline', async () => {
      const closed = `postgres://${state.role}:${encodeURIComponent(state.password)}@127.0.0.1:1/${state.database}`;
      const result = await cli.run([...folderArgs(), '--connect-timeout-ms', '3500'], {
        env: { DATABASE_URL: closed },
      });
      expect([result.code, result.report.error?.reason]).toEqual([3, 'refused']);
      expect(result.stderr).toContain('database not answering yet (attempt 1)');
      expect(result.report.connection).toBeNull();
    });

    it('a host that does not resolve: exit 3, dns', async () => {
      const nowhere = `postgres://${state.role}:${encodeURIComponent(state.password)}@db.example.invalid:5432/x`;
      const result = await cli.run([...folderArgs(), '--connect-timeout-ms', '1500'], {
        env: { DATABASE_URL: nowhere },
      });
      expect([result.code, result.report.error?.reason]).toEqual([3, 'dns']);
    });

    it('sslmode=require against a server without TLS: exit 3, tls, not retried; the pg warning is one stderr line', async () => {
      const result = await cli.run([...folderArgs(), '--connect-timeout-ms', '20000'], {
        env: { DATABASE_URL: `${state.url}?sslmode=require` },
      });
      expect([result.code, result.report.error?.reason]).toEqual([3, 'tls']);
      expect(result.stderr).not.toContain('database not answering yet');
      const warnings = result.stderr.split('\n').filter((line) => line.startsWith('warning:'));
      expect(warnings).toHaveLength(1);
      // The rest of pg's multi-line warning is not printed (the default printer would print all of it).
      expect(result.stderr).not.toContain('To prepare for this change');
    });
  });

  describe('usage errors (exit 2, before any connection)', () => {
    const closedPortUrl = () =>
      `postgres://${state.role}:${encodeURIComponent(state.password)}@127.0.0.1:1/x`;

    it.each([
      ['no command', [] as string[]],
      ['an unknown command', ['migrat']],
      ['--folder missing', ['migrate', '--lock-key', 'k']],
      ['--lock-key missing', ['migrate', '--folder', '.']],
      ['an unknown flag', ['migrate', '--folder', '.', '--lock-key', 'k', '--lock-timout-ms', '5']],
      ['a unit in a number', ['migrate', '--folder', '.', '--lock-key', 'k', '--lock-timeout-ms', '5s']],
      [
        'a number the library refuses',
        ['migrate', '--folder', '.', '--lock-key', 'k', '--lock-timeout-ms', '0'],
      ],
      ['an extra positional', ['migrate', 'extra', '--folder', '.', '--lock-key', 'k']],
      ['a flag of another command', ['plan', '--folder', '.', '--lock-key', 'k']],
      ['a folder that does not exist', ['migrate', '--folder', 'nope', '--lock-key', 'k']],
    ])('%s', async (_label, args) => {
      // The URL points at a closed port: had the CLI tried to connect, the code would be 3.
      const result = await cli.run([...args, '--json'], { env: { DATABASE_URL: closedPortUrl() } });
      expect([result.code, result.report.outcome, result.report.connection]).toEqual([
        2,
        'usage-error',
        null,
      ]);
      valid(result.report);
    });

    const VISIBLE = 'visible in the process list';
    it.each([
      [
        'a URL as a positional',
        (token: string) => ({ args: ['migrate', `postgres://u:${token}@h/db`], env: {} }),
        VISIBLE,
      ],
      [
        'a URL as the --url-env value',
        (token: string) => ({ args: ['migrate', '--url-env', `postgres://u:${token}@h/db`], env: {} }),
        VISIBLE,
      ],
      [
        'a DSN with password= as a positional',
        (token: string) => ({ args: ['migrate', `host=h password=${token}`], env: {} }),
        VISIBLE,
      ],
      ['DATABASE_URL unset', () => ({ args: ['migrate'], env: {} }), 'DATABASE_URL is not set'],
      [
        'DATABASE_URL empty',
        () => ({ args: ['migrate'], env: { DATABASE_URL: '' } }),
        'DATABASE_URL is empty',
      ],
      [
        'another scheme',
        (token: string) => ({ args: ['migrate'], env: { DATABASE_URL: `mysql://u:${token}@h/db` } }),
        'must start with postgres://',
      ],
      [
        'no scheme (pg would put the password in the database name)',
        (token: string) => ({ args: ['migrate'], env: { DATABASE_URL: `u:S${token}@h/db` } }),
        'must start with postgres://',
      ],
      [
        'a bad port (the URL parse error carries the input)',
        (token: string) => ({
          args: ['migrate'],
          env: { DATABASE_URL: `postgres://u:${token}@h:badport/db` },
        }),
        'not a valid URL',
      ],
      [
        '--pg-env without PGHOST',
        (token: string) => ({ args: ['migrate', '--pg-env'], env: { PGDATABASE: 'x', PGPASSWORD: token } }),
        'PGHOST is not set',
      ],
    ])('%s: exit 2, the value never echoed', async (_label, make, message) => {
      const { args, env } = make(state.token);
      const folder = folderOf(THREE.slice(0, 1));
      const result = await cli.run([...args, '--folder', folder, '--lock-key', 'k', '--json', '--debug'], {
        env,
      });
      expect([result.code, result.report.outcome]).toEqual([2, 'usage-error']);
      expect(result.report.error?.message).toContain(message);
    });

    it('an unwritable --json-file: exit 2 before connecting', async () => {
      const result = await cli.run(
        [
          'migrate',
          '--folder',
          '.',
          '--lock-key',
          'k',
          '--json-file',
          join(state.project, 'no', 'such', 'dir', 'r.json'),
          '--json',
        ],
        { env: { DATABASE_URL: closedPortUrl() } },
      );
      expect([result.code, result.report.outcome]).toEqual([2, 'usage-error']);
      expect(result.report.error?.message).toContain('cannot write there');
    });

    it('--json-file naming an existing directory: exit 2 before connecting, not a lost report at the end', async () => {
      const dir = join(state.project, 'report-dir');
      mkdirSync(dir, { recursive: true });
      const result = await cli.run(
        ['plan', '--folder', folderOf(THREE.slice(0, 1)), '--json-file', dir, '--json'],
        { env: { DATABASE_URL: closedPortUrl() } },
      );
      expect([result.code, result.report.outcome, result.report.connection]).toEqual([
        2,
        'usage-error',
        null,
      ]);
      expect(result.report.error?.message).toContain('is a directory');
      valid(result.report);
    });

    it('a password with an unencoded "/" before a port-like part: exit 2, never read as host and port', async () => {
      const base = new URL(adminUrl as string);
      const result = await cli.run(
        ['migrate', '--folder', folderOf(THREE.slice(0, 1)), '--lock-key', 'k', '--json'],
        {
          env: {
            DATABASE_URL: `postgres://${state.role}:5544/${state.token}@${base.hostname}:${base.port || '5432'}/x`,
          },
        },
      );
      expect([result.code, result.report.outcome, result.report.connection]).toEqual([
        2,
        'usage-error',
        null,
      ]);
      expect(result.report.error?.message).toContain('"@" after the host part');
    });

    it('--help with --json prints the help text (documented: help and version are text only)', async () => {
      const result = await cli.run(['migrate', '--help', '--json'], { env: {} });
      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/^Usage: pg-migrate migrate /);
    });

    it('text mode: the reason on stderr, nothing on stdout', async () => {
      const result = await cli.run(['migrate', '--folder', '.'], { env: { DATABASE_URL: closedPortUrl() } });
      expect([result.code, result.stdout]).toEqual([2, '']);
      expect(result.stderr).toContain('--lock-key is required');
    });
  });

  describe('drizzle-orm resolution', () => {
    it('the project has the other drizzle-orm line: exit 2 naming both versions', async () => {
      const project = cli.projectWith(state.otherLine);
      const result = await cli.run([
        'migrate',
        '--folder',
        folderOf(THREE.slice(0, 1)),
        '--lock-key',
        'k',
        '--project-dir',
        project,
        '--json',
      ]);
      expect([result.code, result.report.outcome]).toEqual([2, 'usage-error']);
      const own = JSON.parse(
        readFileSync(join(state.project, 'node_modules', 'drizzle-orm', 'package.json'), 'utf8'),
      ).version;
      const other = JSON.parse(
        readFileSync(join(project, 'node_modules', 'drizzle-orm', 'package.json'), 'utf8'),
      ).version;
      expect(result.report.error?.message).toContain(`the project uses drizzle-orm ${other}`);
      expect(result.report.error?.message).toContain(`pg-migrate would run drizzle-orm ${own}`);
    });

    it('--version without drizzle-orm installed: exit 0, "drizzle-orm: not found" (the CLI does not load it first)', async () => {
      const bare = cli.install(undefined);
      const result = await cli.run(['--version'], {
        cli: join(bare, 'node_modules', '@hoshinotatsuya', 'pg-migrate', 'dist', 'cli', 'pg-migrate.js'),
        cwd: bare,
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('drizzle-orm: not found');
      const run = await cli.run(
        ['migrate', '--folder', folderOf(THREE.slice(0, 1)), '--lock-key', 'k', '--json'],
        {
          cli: join(bare, 'node_modules', '@hoshinotatsuya', 'pg-migrate', 'dist', 'cli', 'pg-migrate.js'),
          cwd: bare,
        },
      );
      expect([run.code, run.report.outcome]).toEqual([2, 'usage-error']);
      expect(run.report.error?.message).toContain('drizzle-orm is not installed');
    });
  });

  describe('plan', () => {
    it('lists the pending migrations (exit 0); --fail-if-pending: exit 10; after migrate: nothing pending', async () => {
      const folder = folderOf(THREE);
      const plan = await cli.run(['plan', '--folder', folder, '--json']);
      expect([plan.code, plan.report.outcome, plan.report.pending]).toEqual([0, 'planned', 3]);
      valid(plan.report);
      const text = await cli.run(['plan', '--folder', folder]);
      expect(text.stdout).toContain(migrationNames.of('0001_items_status_idx'));
      const failing = await cli.run(['plan', '--folder', folder, '--fail-if-pending', '--json']);
      expect([failing.code, failing.report.outcome]).toEqual([10, 'pending']);
      expect(await journalRows()).toBe(0);
      await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec']);
      const after = await cli.run(['plan', '--folder', folder, '--fail-if-pending', '--json']);
      expect([after.code, after.report.outcome, after.report.pending]).toEqual([0, 'planned', 0]);
    });

    it("applied migrations edited since (or another application's folder with the same timestamps): listed; --fail-if-edited: exit 10", async () => {
      const applied = [
        { tag: '0000_a', statements: ['CREATE TABLE a (id integer)'] },
        { tag: '0001_b', statements: ['CREATE TABLE b (id integer)'] },
      ];
      expect((await cli.run(['migrate', '--folder', folderOf(applied), '--lock-key', 'spec'])).code).toBe(0);
      const other = folderOf([
        { tag: '0000_a', statements: ['CREATE TABLE a (id integer)'] },
        { tag: '0001_b', statements: ['CREATE TABLE other_b (id integer)'] },
      ]);
      const plan = await cli.run(['plan', '--folder', other, '--fail-if-pending', '--json']);
      expect([plan.code, plan.report.outcome, plan.report.pending, plan.report.plan?.edited]).toEqual([
        0,
        'planned',
        0,
        [migrationNames.of('0001_b')],
      ]);
      valid(plan.report);
      const text = await cli.run(['plan', '--folder', other]);
      expect(text.stdout).toContain(`edited after being applied`);
      expect(text.stdout).toContain(migrationNames.of('0001_b'));
      const failing = await cli.run(['plan', '--folder', other, '--fail-if-edited', '--json']);
      expect([failing.code, failing.report.outcome]).toEqual([10, 'edited']);
      const clean = await cli.run(['plan', '--folder', folderOf(applied), '--fail-if-edited', '--json']);
      expect([clean.code, clean.report.plan?.edited]).toEqual([0, []]);
    });

    it('a signal stops plan at once (read-only): exit 8', async () => {
      const folder = folderOf(THREE.slice(0, 1));
      expect((await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec'])).code).toBe(0);
      // Another session holds the journal table: plan's read waits behind it.
      let holderDone = false;
      const holder = cli
        .query(
          'BEGIN; LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(8); COMMIT;',
        )
        .then(() => {
          holderDone = true;
        });
      await waitUntil('the holder takes the table lock', async () => {
        const rows = await cli.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'relation' AND mode = 'AccessExclusiveLock' AND granted AND relation = 'drizzle.__drizzle_migrations'::regclass",
        );
        return rows[0]?.n === 1;
      });
      const run = cli.start(['plan', '--folder', folder, '--json']);
      await waitUntil(
        'plan waits for the journal',
        async () =>
          (
            await cli.query(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pg-migrate' AND wait_event_type = 'Lock'",
            )
          )[0]?.n === 1,
        20_000,
      );
      run.child.kill('SIGTERM');
      const result = await run.done;
      expect([result.code, result.report.outcome, result.report.signal]).toEqual([
        8,
        'interrupted',
        'SIGTERM',
      ]);
      // Stopped at once, not after the read: the table lock it waited for is still held.
      expect(holderDone).toBe(false);
      valid(result.report);
      await holder;
    });

    it('a journal with no entries is refused like an empty folder (exit 5), for plan and migrate alike', async () => {
      const folder = folderOf([]);
      for (const args of [
        ['migrate', '--folder', folder, '--lock-key', 'spec', '--json'],
        ['plan', '--folder', folder, '--json'],
      ]) {
        const result = await cli.run(args);
        expect([result.code, result.report.outcome, result.report.error?.reason]).toEqual([
          5,
          'refused',
          'folder',
        ]);
        expect(result.report.error?.message).toContain('has no migrations');
        valid(result.report);
      }
    });
  });

  describe('the README shell idiom', () => {
    it.each(['README.md', 'README.ru.md'])(
      'the POSIX block of %s captures the exit code under set -e',
      async (readme) => {
        const block = /<!-- shell: exit-code -->\n```sh\n([\s\S]*?)```/.exec(
          readFileSync(join(ROOT, readme), 'utf8'),
        )?.[1];
        expect(block).toContain('npx --no-install pg-migrate');
        const script = `pgm() { "${process.execPath}" "${state.cli}" "$@"; }\n${(block as string).replaceAll('npx --no-install pg-migrate', 'pgm')}`;
        // DATABASE_URL unset: the CLI exits 2; the idiom must report 2, not 0.
        const run = spawnSync('sh', ['-c', script], {
          cwd: state.project,
          env: { PATH: process.env.PATH ?? '' },
          encoding: 'utf8',
        });
        expect([run.status, run.stdout.trim().split('\n').at(-1)]).toEqual([0, 'pg-migrate exit code: 2']);
      },
    );
  });

  describe('drift', () => {
    /** A folder with drizzle-kit snapshots of this run's line. */
    const snapshotFolder = (): string => {
      const folder = mkdtempSync(join(tmpdir(), 'pg-migrate-cli-drift-'));
      folders.push(folder);
      if (V1) {
        cpSync(join(ROOT, 'test-fixtures', 'drizzle-kit-1', 'evolve'), folder, { recursive: true });
        return folder;
      }
      mkdirSync(join(folder, 'meta'));
      writeFileSync(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({
          version: '7',
          dialect: 'postgresql',
          entries: [{ idx: 0, version: '7', when: 1700000000000, tag: '0000_init', breakpoints: true }],
        }),
      );
      writeFileSync(
        join(folder, '0000_init.sql'),
        'CREATE TABLE "items" ("id" serial PRIMARY KEY NOT NULL, "name" text NOT NULL);',
      );
      writeFileSync(
        join(folder, 'meta', '0000_snapshot.json'),
        JSON.stringify({
          id: 'a',
          prevId: '00000000-0000-0000-0000-000000000000',
          version: '7',
          dialect: 'postgresql',
          tables: {
            'public.items': {
              name: 'items',
              schema: '',
              columns: {
                id: { name: 'id', type: 'serial', primaryKey: true, notNull: true },
                name: { name: 'name', type: 'text', primaryKey: false, notNull: true },
              },
              indexes: {},
              foreignKeys: {},
              compositePrimaryKeys: {},
              uniqueConstraints: {},
              policies: {},
              checkConstraints: {},
              isRLSEnabled: false,
            },
          },
          enums: {},
          schemas: {},
          sequences: {},
          roles: {},
          policies: {},
          views: {},
          _meta: { columns: {}, schemas: {}, tables: {} },
        }),
      );
      return folder;
    };

    it('clean: exit 0; after a manual ALTER TABLE: exit 10 with the column; snapshots that cannot be read: exit 11', async () => {
      const folder = snapshotFolder();
      expect((await cli.run(['migrate', '--folder', folder, '--lock-key', 'spec'])).code).toBe(0);
      const clean = await cli.run(['drift', '--folder', folder, '--json']);
      expect([clean.code, clean.report.outcome, clean.report.drift]).toEqual([0, 'no-drift', []]);
      valid(clean.report);
      const table = V1 ? 'counters' : 'items';
      await cli.query(`ALTER TABLE ${table} ADD COLUMN manual_extra integer`);
      const drifted = await cli.run(['drift', '--folder', folder, '--json']);
      expect([drifted.code, drifted.report.outcome]).toEqual([10, 'drift']);
      expect(drifted.report.drift).toContainEqual(
        expect.objectContaining({ kind: 'extra-column', object: `public.${table}.manual_extra` }),
      );
      valid(drifted.report);
      const text = await cli.run(['drift', '--folder', folder]);
      expect(text.stdout).toContain(`extra-column public.${table}.manual_extra`);
      if (V1) {
        const last = join(folder, '20261207060244_users_bio', 'snapshot.json');
        writeFileSync(last, '{');
      } else {
        rmSync(join(folder, 'meta', '0000_snapshot.json'));
      }
      const broken = await cli.run(['drift', '--folder', folder, '--json']);
      expect([broken.code, broken.report.outcome, broken.report.error?.reason]).toEqual([
        11,
        'undetermined',
        'snapshot',
      ]);
      valid(broken.report);
      expect(existsSync(folder)).toBe(true);
    });
  });
});

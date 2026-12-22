import type { Client } from 'pg';

import { runMigrations } from './run-migrations';
import { migratorDatabase } from './testing/migrator-database';
import { writeMigrations } from './testing/test-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

/**
 * A file that ends drizzle's transaction itself, usually to get a `CREATE INDEX CONCURRENTLY` out of it. drizzle-orm
 * applies such a file; a transaction of pg-migrate around drizzle's would make drizzle's a savepoint, and `COMMIT`
 * destroys it.
 */
describeDb('drizzle-orm 1.x: a migration with its own COMMIT [needs PG_TEST_URL]', () => {
  const { state, log, connect } = migratorDatabase(adminUrl);
  const run = (client: Client) =>
    runMigrations(client, { lockKey: 'k', migrationsFolder: state.folder, log });
  const FILES: ReadonlyArray<[string, string[]]> = [
    ['BEGIN and COMMIT as statements', ['BEGIN', 'CREATE TABLE x (id integer)', 'COMMIT']],
    ['BEGIN and COMMIT in one chunk', ['BEGIN; CREATE TABLE x (id integer); COMMIT;']],
    [
      'an index built between COMMIT and BEGIN',
      ['CREATE TABLE x (id integer)', 'COMMIT', 'CREATE INDEX CONCURRENTLY xi ON x (id)', 'BEGIN'],
    ],
    ['COMMIT only', ['CREATE TABLE x (id integer)', 'COMMIT', 'CREATE INDEX CONCURRENTLY xi ON x (id)']],
  ];

  it.each(FILES)(
    '%s: alone and in a step with another migration, applied once and recorded',
    async (_, statements) => {
      for (const others of [[], [{ tag: 'before', statements: ['CREATE TABLE y (id integer)'] }]]) {
        state.folder = writeMigrations([...others, { tag: 'own', statements }]);
        const client = await connect();
        await client.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
        await client.query('DROP TABLE IF EXISTS x, y');
        expect((await run(client)).steps).toHaveLength(1);
        expect((await client.query("SELECT to_regclass('x') AS x")).rows).toEqual([{ x: 'x' }]);
        expect((await client.query('SELECT 1 FROM drizzle.__drizzle_migrations')).rows).toHaveLength(
          others.length + 1,
        );
        expect((await run(client)).steps).toEqual([]);
      }
    },
  );

  it('a later migration fails: the error does not say that everything was rolled back', async () => {
    state.folder = writeMigrations([
      { tag: 'a', statements: ['CREATE TABLE a (id integer)', 'COMMIT'] },
      { tag: 'b', statements: ['ALTER TABLE busy ADD COLUMN n text'] },
    ]);
    const client = await connect();
    const holder = await connect();
    await holder.query('CREATE TABLE busy (id integer)');
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE busy');
    const failure = (attempts: number): Promise<Error> =>
      runMigrations(client, {
        lockKey: 'k',
        migrationsFolder: state.folder,
        log,
        lockTimeoutMs: 200,
        lockTimeoutRetry: { attempts, backoffMs: 1 },
      }).then(
        () => new Error('no failure'),
        (failed: Error) => failed,
      );
    const { message } = await failure(1);
    expect((await client.query("SELECT to_regclass('a') AS a")).rows).toEqual([{ a: 'a' }]);
    expect(message).toMatch(/lock timeout/);
    expect(message).toMatch(/ends the transaction itself \(COMMIT\)/);
    expect(message).toMatch(/What the file committed itself stays applied/);
    expect(message).not.toMatch(/rolled back/);
    await client.query('DROP SCHEMA drizzle CASCADE');
    await client.query('DROP TABLE a');
    // The repeat has only the second migration left, and that one really is rolled back.
    expect((await failure(2)).message).toMatch(/_b \(in a transaction\)/);
    await holder.query('ROLLBACK');
    const retry = state.lines.filter((line) => line.includes('repeating in'));
    expect(retry).toHaveLength(1);
    expect(retry[0]).toMatch(/what it committed stays/);
  });
});

import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { migrationFailure } from './migration-failure';

/**
 * The migration failure cause reaches the error text: the deploy entry point logs
 * only `message`, and Drizzle puts the SQL there and the cause into `cause`.
 */
describe('migrationFailure', () => {
  const drizzleFailure = (cause: unknown): Error =>
    new Error('Failed query: DO $$ … $$\nparams: ', { cause });

  it('message, detail and hint of the database error are in the text; the statement SQL is not', () => {
    const database = Object.assign(new Error('migration session time zone "UTC"'), {
      detail: 'rows exist',
      hint: 'check SHOW timezone',
    });

    const failure = migrationFailure(drizzleFailure(database));

    expect(failure.message).toBe(
      'Migrations not applied: migration session time zone "UTC"\ndetail: rows exist\nhint: check SHOW timezone',
    );
    expect(failure.message).not.toContain('Failed query');
    expect((failure.cause as Error).cause).toBe(database);
  });

  it('an error without cause (connection refusal): its own message', () => {
    expect(migrationFailure(new Error('connect ECONNREFUSED')).message).toBe(
      'Migrations not applied: connect ECONNREFUSED',
    );
  });

  // On an expired lock_timeout Postgres answers with one line, without a table and without
  // a holder; without a hint the operator cannot tell it from a database failure.
  it('lock_timeout refusal (55P03) comes with a hint: who holds it, that repeating is safe, the caller ceiling', () => {
    const database = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });

    const lines = migrationFailure(drizzleFailure(database), 12_345).message.split('\n');

    expect(lines[0]).toBe('Migrations not applied: canceling statement due to lock timeout');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('longer than 12345 ms');
    expect(lines[1]).toContain('repeating is safe');
    expect(lines[1]).toContain('FROM pg_stat_activity');
  });

  // A lock on a relation is tagged with its database, while pg_stat_activity lists the whole cluster, and the
  // operator's own query has xact_start set: without both filters the list leads to terminating the wrong session.
  // That the query returns the right rows is checked against a server in run-edges.db.spec.ts.
  it('the 55P03 holder query is limited to this database and leaves out the session that runs it', () => {
    const database = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });

    const message = migrationFailure(drizzleFailure(database)).message;
    const query = /Who holds it \(run in the migrated database\): (SELECT [^;]+);/.exec(message)?.[1];

    expect(query).toMatch(/ FROM pg_stat_activity WHERE /);
    expect(query).toContain('datname = current_database()');
    expect(query).toContain('pid <> pg_backend_pid()');
  });

  it('without a caller ceiling: the default ceiling', () => {
    const database = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });

    expect(migrationFailure(drizzleFailure(database)).message).toContain(
      `longer than ${MIGRATE_DEFAULTS.LOCK_TIMEOUT_MS} ms`,
    );
  });

  it('the lock hint is only for 55P03, not for any code', () => {
    const database = Object.assign(new Error('duplicate key value'), { code: '23505' });

    expect(migrationFailure(drizzleFailure(database)).message).toBe(
      'Migrations not applied: duplicate key value',
    );
  });

  it('a non-Error becomes a string instead of getting lost', () => {
    expect(migrationFailure('disconnect').message).toBe('Migrations not applied: disconnect');
  });
});

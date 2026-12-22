import { endsTransaction } from './ends-transaction';
import { postgresIdentifier } from './postgres-identifier';
import { sqlWithoutLiterals } from './sql-without-literals';

describe('SQL text: $1 outside literals, names as Postgres will store them', () => {
  it.each([
    ['UPDATE t SET a = 1 WHERE id IN (SELECT id FROM t WHERE a IS NULL LIMIT $1)', true],
    ['UPDATE t SET a = 1 -- batch $1\nWHERE a IS NULL', false],
    ["UPDATE t SET note = 'cost $1' WHERE note IS NULL", false],
    ['UPDATE t SET note = $$price $1$$ WHERE note IS NULL', false],
    ['/* $1 */ UPDATE t SET a = 1 WHERE a IS NULL', false],
    ['UPDATE t SET "col$1" = 1 WHERE a IS NULL', false],
    ['UPDATE t SET a = $10 WHERE a IS NULL', false],
  ])('$1 outside comments and strings: %s → %s', (statement, parameter) => {
    expect(/\$1(?!\d)/.test(sqlWithoutLiterals(statement))).toBe(parameter);
  });

  it('a name longer than 63 bytes is cut the way Postgres cuts it (at a character boundary)', () => {
    expect(postgresIdentifier('a'.repeat(70))).toBe('a'.repeat(63));
    // A two-byte UTF-8 character (é, U+00E9): 40 of them are 80 bytes, cut to 31 whole characters.
    expect(postgresIdentifier('é'.repeat(40))).toBe('é'.repeat(31));
    expect(postgresIdentifier('short')).toBe('short');
  });

  it.each([
    ['COMMIT', true],
    ['commit;', true],
    ['-- out of the transaction\nCOMMIT AND CHAIN', true],
    ['BEGIN; CREATE TABLE x (); END', true],
    ['ROLLBACK', true],
    ['ROLLBACK WORK', true],
    ['ABORT', true],
    ["PREPARE TRANSACTION 'x'", true],
    ['BEGIN', false],
    ['SAVEPOINT a; ROLLBACK TO a', false],
    ['ROLLBACK TRANSACTION TO SAVEPOINT a', false],
    ['CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$', false],
    ['CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; END', false],
    ["INSERT INTO t VALUES ('; COMMIT')", false],
    ['CREATE TABLE commits (id integer)', false],
    ['CREATE TABLE t (id integer) ON COMMIT DROP', false],
  ])('ends the transaction it runs in: %s → %s', (statement, ends) => {
    expect(endsTransaction(['SELECT 1', statement])).toBe(ends);
  });
});

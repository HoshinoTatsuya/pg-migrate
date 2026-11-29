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
});

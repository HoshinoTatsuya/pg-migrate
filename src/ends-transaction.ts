import { sqlWithoutLiterals } from './sql-without-literals';

/**
 * Whether a migration ends the transaction it runs in: `COMMIT`, `END`, `ROLLBACK` (not `ROLLBACK TO`), `ABORT` or
 * `PREPARE TRANSACTION` as a statement of its own. People write `COMMIT` to get a `CREATE INDEX CONCURRENTLY` out of
 * drizzle's transaction. Function bodies are not looked into: `$$ … END $$` is a literal, and the `END` of
 * `BEGIN ATOMIC` is not counted.
 */
export function endsTransaction(statements: readonly string[]): boolean {
  return statements.some((text) => {
    const sql = sqlWithoutLiterals(text);
    const words = /\bBEGIN\s+ATOMIC\b/i.test(sql) ? 'COMMIT|ABORT' : 'COMMIT|ABORT|END';
    const ending = new RegExp(
      String.raw`^\s*(?:(?:${words})\b|ROLLBACK\b(?!\s+(?:(?:WORK|TRANSACTION)\s+)?TO\b)|PREPARE\s+TRANSACTION\b)`,
      'i',
    );
    return sql.split(';').some((statement) => ending.test(statement));
  });
}

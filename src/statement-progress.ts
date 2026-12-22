import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { DrizzleMigration } from './types/drizzle-migration.type';
import type { JournalLocation } from './types/journal-location.type';

/**
 * The row of a `-- drizzle:no-transaction` migration while it runs, written as drizzle-orm 1.x (rc.7 and later)
 * writes it: inserted before the first statement with no `applied_at` and an empty list, updated after every
 * statement, completed at the end. A run that stops anywhere leaves a row that both pg-migrate and drizzle's own
 * `migrate()` continue from.
 */
export class StatementProgress {
  private constructor(
    private readonly client: Client,
    private readonly table: string,
    private readonly id: number,
    private readonly file: DrizzleMigration,
    private readonly hashes: readonly string[],
  ) {}

  /** `id`: the row an earlier run left; without it a new row is inserted. */
  public static async open(
    client: Client,
    journal: JournalLocation,
    file: DrizzleMigration,
    hashes: readonly string[],
    id: number | undefined,
  ): Promise<StatementProgress> {
    const table = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
    if (id !== undefined) {
      return new StatementProgress(client, table, id, file, hashes);
    }
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO ${table} ("hash", "created_at", "name", "applied_at", "applied_statements")
       VALUES ($1, $2, $3, NULL, '[]') RETURNING id`,
      [file.hash, file.folderMillis, file.name],
    );
    const [row] = rows;
    if (row === undefined) {
      throw new Error(`the row of migration ${file.name} was not inserted into ${table}`);
    }
    return new StatementProgress(client, table, row.id, file, hashes);
  }

  /** The first `count` statements are applied. */
  public async applied(count: number): Promise<void> {
    await this.client.query(this.recordSql(count));
  }

  /** What `applied` runs, as text: the operator runs it when it could not be (hashes are hexadecimal, `id` a number). */
  public recordSql(count: number): string {
    return (
      `UPDATE ${this.table} SET "error_statement" = NULL, "error" = NULL, ` +
      `"applied_statements" = '${JSON.stringify(this.hashes.slice(0, count))}' WHERE "id" = ${this.id}`
    );
  }

  /** Best effort: the statement's own failure is the one to report, whether or not this is written. */
  public async failed(statement: string, error: unknown): Promise<void> {
    await this.client
      .query(`UPDATE ${this.table} SET "error_statement" = $1, "error" = $2 WHERE "id" = $3`, [
        statement,
        error instanceof Error ? error.message : String(error),
        this.id,
      ])
      .catch(() => undefined);
  }

  /** The whole migration is applied: the row is now the one a transactional migration has. */
  public async finish(): Promise<void> {
    await this.client.query(
      `UPDATE ${this.table} SET "hash" = $1, "applied_at" = now(), "error_statement" = NULL, "error" = NULL,
              "applied_statements" = NULL WHERE "id" = $2`,
      [this.file.hash, this.id],
    );
  }
}

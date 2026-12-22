import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';

/**
 * The migrations table and the no-transaction protocol of drizzle-orm 1.0.0-rc.7, written from its source
 * (`up-migrations/pg-program.ts` of the `rc7` branch, read 2026-12-22) while the release is not on npm: the other
 * side of the agreement tests. It shares no code with pg-migrate on purpose. Replace it with the package's own
 * `migrate()` when rc.7 is published.
 */
export const drizzleRc7 = {
  createTable: async (client: Client): Promise<void> => {
    await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
    await client.query(`CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, name text, created_at bigint, hash text NOT NULL,
      applied_at timestamp with time zone DEFAULT now(), error_statement text, error text, applied_statements text)`);
  },

  migrate: async (client: Client, folder: string): Promise<void> => {
    const { rows } = await client.query<{ id: number; name: string; applied_statements: string | null }>(
      `SELECT id, name, applied_statements FROM drizzle.__drizzle_migrations`,
    );
    for (const name of readdirSync(folder).sort()) {
      if (rows.some((row) => row.name === name && row.applied_statements === null)) {
        continue;
      }
      const text = readFileSync(join(folder, name, 'migration.sql'), 'utf8');
      const hash = createHash('sha256').update(text).digest('hex');
      const millis = Date.parse(
        name.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d).*$/, '$1-$2-$3T$4:$5:$6Z'),
      );
      const marked = text.split('\n')[0]?.trim() === '-- drizzle:no-transaction';
      const statements = (marked ? text.slice(text.indexOf('\n')) : text).split('--> statement-breakpoint');
      if (!marked) {
        await client.query('BEGIN');
        try {
          for (const statement of statements) {
            await client.query(statement);
          }
          await client.query(
            `INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name) VALUES ($1, $2, $3)`,
            [hash, millis, name],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
        continue;
      }
      const hashes = statements.map(
        (statement, index) => `st${index + 1}:${createHash('sha256').update(statement.trim()).digest('hex')}`,
      );
      const partial = rows.find((row) => row.name === name);
      const applied = JSON.parse(partial?.applied_statements ?? '[]') as string[];
      if (applied.some((value, index) => value !== hashes[index])) {
        throw new Error(`Migration "${name}" is partially applied, and a statement has changed`);
      }
      const id =
        partial?.id ??
        (
          await client.query<{ id: number }>(
            `INSERT INTO drizzle.__drizzle_migrations (hash, created_at, name, applied_at, applied_statements)
             VALUES ($1, $2, $3, NULL, '[]') RETURNING id`,
            [hash, millis, name],
          )
        ).rows[0]?.id;
      for (const [index, statement] of statements.entries()) {
        if (index < applied.length) {
          continue;
        }
        try {
          await client.query(statement);
        } catch (error) {
          await client.query(
            `UPDATE drizzle.__drizzle_migrations SET error_statement = $1, error = $2 WHERE id = $3`,
            [statement, (error as Error).message, id],
          );
          throw error;
        }
        await client.query(
          `UPDATE drizzle.__drizzle_migrations SET error_statement = NULL, error = NULL, applied_statements = $1 WHERE id = $2`,
          [JSON.stringify(hashes.slice(0, index + 1)), id],
        );
      }
      await client.query(
        `UPDATE drizzle.__drizzle_migrations SET hash = $1, applied_at = now(), error_statement = NULL, error = NULL, applied_statements = NULL WHERE id = $2`,
        [hash, id],
      );
    }
  },
};

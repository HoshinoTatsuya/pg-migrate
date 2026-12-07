import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The schemas the folder's migrations create (`CREATE SCHEMA [IF NOT EXISTS] name`, what drizzle-kit writes for
 * a `pgSchema`) or rename to (`ALTER SCHEMA … RENAME TO name`), as the catalog spells them. The INVALID-index
 * check covers them on top of `schema`, `migrationsSchema` and `invalidIndexSchemas`: a table of the
 * application in its own schema would otherwise be out of sight unless someone remembered to list it.
 * Comments are skipped; a string literal that happens to read like one of these statements only adds a schema
 * to look at, and a schema that does not exist costs an empty catalog query.
 */
export function schemasCreatedIn(folder: MigrationsFolder): string[] {
  const ident = String.raw`"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*`;
  const patterns = [
    new RegExp(String.raw`\bCREATE\s+SCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?(${ident})`, 'giu'),
    new RegExp(String.raw`\bALTER\s+SCHEMA\s+(?:${ident})\s+RENAME\s+TO\s+(${ident})`, 'giu'),
  ];
  const found = new Set<string>();
  for (const migration of folder.migrations) {
    for (const statement of migration.file.sql) {
      const code = statement.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
      for (const pattern of patterns) {
        for (const [, name = ''] of code.matchAll(pattern)) {
          if (name.startsWith('"')) {
            found.add(name.slice(1, -1).replaceAll('""', '"'));
          } else if (name.toUpperCase() !== 'AUTHORIZATION') {
            // Postgres folds an unquoted identifier to lower case (ASCII letters only).
            found.add(name.replace(/[A-Z]/g, (letter) => letter.toLowerCase()));
          }
        }
      }
    }
  }
  return [...found];
}

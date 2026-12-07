/**
 * The parts of `CREATE [UNIQUE] INDEX [CONCURRENTLY] IF NOT EXISTS name ON [ONLY] table …` that the check of a
 * skipped build needs (`parseCreateIndexIfNotExists`).
 */
export interface CreateIndexStatement {
  /** The index name as the catalog spells it: unquoted, an unquoted name folded to lower case. */
  readonly name: string;
  /** The table as written in the statement (quoting kept), for `to_regclass` and `LIKE`. */
  readonly table: string;
  readonly unique: boolean;
  /** Everything after the table (`USING …`, the columns, INCLUDE, WITH, WHERE), trailing semicolons removed. */
  readonly rest: string;
}

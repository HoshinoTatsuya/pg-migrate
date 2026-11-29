/** Which lock a statement takes on an existing table and what it blocks. */
export interface StatementLock {
  /** Postgres lock mode; `undefined` means not classified (check by hand). */
  readonly mode: string | undefined;
  readonly blocksWrites: boolean;
  readonly blocksReads: boolean;
  readonly note: string;
}

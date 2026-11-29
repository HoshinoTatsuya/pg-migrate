/** drizzle-kit `meta/_journal.json`: entries in apply order. */
export interface JournalFile {
  readonly entries: ReadonlyArray<{
    readonly idx?: number;
    readonly tag: string;
    readonly when: number;
    readonly [key: string]: unknown;
  }>;
  readonly [key: string]: unknown;
}

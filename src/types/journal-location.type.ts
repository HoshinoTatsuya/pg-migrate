/** Where drizzle keeps the journal of applied migrations. */
export interface JournalLocation {
  readonly schema: string;
  readonly table: string;
}

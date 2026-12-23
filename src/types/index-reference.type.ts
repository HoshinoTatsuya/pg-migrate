/** An index named in a migration, as the catalog spells it. Without a schema: whichever `search_path` finds. */
export interface IndexReference {
  readonly schema: string | null;
  readonly index: string;
}

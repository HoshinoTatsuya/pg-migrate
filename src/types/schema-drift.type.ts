/** A drift between the live database and the drizzle-kit snapshot. */
export interface SchemaDrift {
  readonly kind:
    | 'missing-table'
    | 'extra-table'
    | 'missing-column'
    | 'extra-column'
    | 'column-type'
    | 'column-nullability'
    | 'column-default'
    | 'missing-index'
    | 'extra-index'
    | 'index-uniqueness'
    | 'index-invalid'
    | 'missing-constraint'
    | 'extra-constraint';
  /**
   * `schema.table`, `schema.table.column`, `schema.index`; a constraint is
   * `schema.table.name` or `schema.table PRIMARY KEY (columns)`.
   */
  readonly object: string;
  /** What the snapshot has and what the database has: for type, NOT NULL, DEFAULT, uniqueness; the constraint kind. */
  readonly expected?: string;
  readonly actual?: string;
}

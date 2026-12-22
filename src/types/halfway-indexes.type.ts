/** Indexes created by the statements of migrations that stopped halfway, as `schema.index` (`halfwayIndexes`). */
export interface HalfwayIndexes {
  /** By a statement that is applied. */
  readonly built: ReadonlySet<string>;
  /** By a statement the next run still has to apply. */
  readonly remaining: ReadonlySet<string>;
}

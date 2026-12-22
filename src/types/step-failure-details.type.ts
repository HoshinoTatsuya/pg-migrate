/** What a failed step left behind, beyond its kind (`MigrationStepError`). */
export interface StepFailureDetails {
  /** The step recorded its statements one by one: the next run continues after them. */
  readonly continues?: boolean;
  /** The last statement succeeded and could not be recorded: the command that records it. */
  readonly recordSql?: string | undefined;
  /** A file of a transactional step ends the transaction itself: what ran before the failure may be committed. */
  readonly endsTransaction?: boolean;
}

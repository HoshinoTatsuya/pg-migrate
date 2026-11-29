import type { JournalLocation } from './journal-location.type';

/** What an apply step needs from the run. */
export interface StepContext {
  readonly journal: JournalLocation;
  readonly log: (line: string) => void;
  /** `lock_timeout` of the migrator session, ms; restored after a step outside a transaction. */
  readonly lockTimeoutMs: number;
  /** `lock_timeout` of a step outside a transaction, ms. */
  readonly noTransactionLockTimeoutMs: number;
  /** Schemas in which INVALID indexes are looked for. */
  readonly invalidIndexSchemas: readonly string[];
  /** Remove INVALID indexes left by a failed step outside a transaction. */
  readonly cleanupInvalidIndexes: boolean;
  readonly signal: AbortSignal | undefined;
}

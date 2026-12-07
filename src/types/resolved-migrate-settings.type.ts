import type { LockKeyHash } from '../constants/lock-key-hash.constant';
import type { JournalLocation } from './journal-location.type';

/** `runMigrations` options checked before the lock, with default values. */
export interface ResolvedMigrateSettings {
  readonly lockTimeoutMs: number;
  readonly noTransactionLockTimeoutMs: number;
  readonly lockPollMs: number;
  readonly hash: LockKeyHash;
  readonly sessionSettings: readonly [string, number][];
  readonly schema: string;
  readonly journal: JournalLocation;
  readonly invalidIndexSchemas: readonly string[];
  /** `schema.index` entries not refused when INVALID. */
  readonly ignoreInvalidIndexes: readonly string[];
  readonly attempts: number;
  readonly backoffMs: number;
  readonly slowMigrationMs: number;
}

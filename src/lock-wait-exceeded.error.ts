/** The advisory lock was not obtained within `lockWaitMs`. Internal: becomes `MigrationRunError` `lock-wait-exceeded`. */
export class LockWaitExceededError extends Error {
  public override readonly name = 'LockWaitExceededError';
}

/**
 * Exit codes of the family's command-line tools: one table, each tool uses a subset. `1` is never "findings":
 * Node.js itself exits with 1 on an uncaught exception, and a gate whose findings code equals the crash code
 * cannot tell "found problems" from "the checker broke". All codes are below 126 (no clash with the shell's
 * and `timeout`'s own codes).
 */
export const EXIT_CODE = Object.freeze({
  /** Done: applied or nothing pending, plan built, no drift, check passed. */
  ok: 0,
  /** Unexpected failure (a bug); also Node.js's own code for a crash. */
  internal: 1,
  /** Wrong call: flags, environment, Node.js version, dependencies, report path. The database was not contacted. */
  usage: 2,
  /** Cannot connect (or a permanent connect error: password, database, TLS); nothing was changed. */
  connect: 3,
  /** The advisory lock was not obtained within the wait ceiling; nothing was changed. Retry later. */
  lockWait: 4,
  /** Refused before any change: a human fix is needed, nothing to undo. */
  refused: 5,
  /** Failed during a migration; what is applied is known and reported. */
  failed: 6,
  /** The connection was lost while a step ran: whether it committed is not known. */
  unknown: 7,
  /** Stopped by a signal; the state is known and reported. */
  interrupted: 8,
  /** The check found problems (drift, pending migrations with --fail-if-pending, scope not ready). */
  findings: 10,
  /** Could not determine (the check itself could not run to the end). */
  undetermined: 11,
});

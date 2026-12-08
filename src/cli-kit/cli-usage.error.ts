/**
 * A wrong call (exit code 2). The message is printed as is, so it never carries a value the user typed unless
 * that value is known to be harmless (a flag name, a number).
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export class CliUsageError extends Error {
  public override readonly name = 'CliUsageError';
}

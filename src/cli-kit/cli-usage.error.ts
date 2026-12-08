/** A wrong call (flags, environment, report path): exit code 2, the message is shown as is. */
export class CliUsageError extends Error {
  public override readonly name = 'CliUsageError';
}

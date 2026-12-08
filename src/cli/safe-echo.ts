/**
 * A flag value fit to repeat in a usage error: at most 80 characters, and never one that could carry a
 * connection string or a password (`://`, `@`). Otherwise `undefined`: the message names the flag only.
 */
export function safeEcho(value: string): string | undefined {
  if (value.includes('://') || value.includes('@') || /password/i.test(value)) {
    return undefined;
  }
  return value.length > 80 ? `${value.slice(0, 80)}…` : value;
}

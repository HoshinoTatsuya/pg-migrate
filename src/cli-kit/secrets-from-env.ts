import { looksLikeConnectionString } from './looks-like-connection-string';
import { secretsOfConnectionString } from './secrets-of-connection-string';

/**
 * The secrets a CLI run must never print, built before anything else can fail: the connection strings in the
 * named environment variables (and in any command-line token that carries one), and `PGPASSWORD` raw and
 * percent-encoded.
 */
export function secretsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
  argv: readonly string[],
): string[] {
  const secrets = new Set<string>();
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value !== '') {
      for (const secret of secretsOfConnectionString(value)) {
        secrets.add(secret);
      }
    }
  }
  for (const token of argv) {
    if (looksLikeConnectionString(token)) {
      for (const secret of secretsOfConnectionString(token)) {
        secrets.add(secret);
      }
    }
  }
  const password = env.PGPASSWORD;
  if (password !== undefined && password !== '') {
    secrets.add(password);
    secrets.add(encodeURIComponent(password));
  }
  return [...secrets];
}

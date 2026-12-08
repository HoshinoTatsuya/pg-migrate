import type { CliConnection } from './cli-connection.type';
import { CliUsageError } from './cli-usage.error';
import { ENV_NAME } from './env-name.constant';
import { POSTGRES_URL_SCHEME } from './postgres-url-scheme.constant';

/**
 * The connection of a CLI run, from the environment only (never from an argument: arguments are visible in the
 * process list and CI logs). `urlEnv` names the variable with the URL (default `DATABASE_URL`); `pgEnv` uses
 * the libpq variables node-postgres reads itself (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`).
 *
 * Refused with `CliUsageError` and without echoing the value: a variable that is unset or empty (an unset
 * GitHub secret expands to an empty string; pg would fall back to localhost and the OS user), a scheme other
 * than `postgres://`/`postgresql://`, a URL that does not parse (an unencoded `/ ? #` in the password), and in
 * `pgEnv` mode a missing `PGHOST` or `PGDATABASE`.
 */
export function connectionFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  choice: { readonly urlEnv: string | undefined; readonly pgEnv: boolean },
  applicationName: string,
): CliConnection {
  if (choice.pgEnv) {
    if (choice.urlEnv !== undefined) {
      throw new CliUsageError('--pg-env and --url-env exclude each other');
    }
    for (const name of ['PGHOST', 'PGDATABASE']) {
      if ((env[name] ?? '').trim() === '') {
        throw new CliUsageError(
          `--pg-env: ${name} is ${env[name] === undefined ? 'not set' : 'empty'} (node-postgres would silently use its default)`,
        );
      }
    }
    return {
      config: { application_name: applicationName },
      display: {
        host: env.PGHOST ?? '',
        port: Number(env.PGPORT ?? '') || 5432,
        database: env.PGDATABASE ?? '',
        user: env.PGUSER ?? env.USER ?? env.USERNAME ?? '',
        source: 'pg-env',
      },
    };
  }
  const name = choice.urlEnv ?? 'DATABASE_URL';
  if (!ENV_NAME.test(name)) {
    throw new CliUsageError(
      '--url-env takes the NAME of an environment variable (letters, digits, _), not its value',
    );
  }
  const value = env[name];
  if (value === undefined) {
    throw new CliUsageError(`${name} is not set: put the connection URL in it (or use --pg-env)`);
  }
  if (value.trim() === '') {
    throw new CliUsageError(
      `${name} is empty (an unset secret in GitHub Actions expands to an empty string)`,
    );
  }
  if (!POSTGRES_URL_SCHEME.test(value)) {
    throw new CliUsageError(`${name} must start with postgres:// or postgresql://`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // The parse error is not shown: Node.js keeps the input on it.
    throw new CliUsageError(
      `${name} is not a valid URL; percent-encode reserved characters of the password (encodeURIComponent)`,
    );
  }
  const query = url.searchParams;
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const port = Number(url.port || query.get('port') || env.PGPORT || '5432');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new CliUsageError(`${name} has an invalid port`);
  }
  return {
    config: { connectionString: value, application_name: applicationName },
    display: {
      host: decode(url.hostname) || query.get('host') || env.PGHOST || 'localhost',
      port,
      database: decode(url.pathname.slice(1)) || query.get('dbname') || env.PGDATABASE || '',
      user: decode(url.username) || query.get('user') || env.PGUSER || env.USER || env.USERNAME || '',
      source: name,
    },
  };
}

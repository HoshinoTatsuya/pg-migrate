import type { CliConnection } from './cli-connection.type';
import { CliUsageError } from './cli-usage.error';
import { ENV_NAME } from './env-name.constant';
import { postgresUrlProblem } from './postgres-url-problem';

/**
 * The connection of a CLI run, from the environment only (never from an argument: arguments are visible in the
 * process list and CI logs). `urlEnv` names the variable with the URL (default `DATABASE_URL`); `pgEnv` uses
 * the libpq variables node-postgres reads itself (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`).
 *
 * Refused with `CliUsageError` and without echoing the value: a variable that is unset or empty (an unset
 * GitHub secret expands to an empty string; pg would fall back to localhost and the OS user), a scheme other
 * than `postgres://`/`postgresql://`, a URL that does not parse or has an `@` after the host part (an unencoded
 * `/ ? #` in the password: `postgresUrlProblem`), a URL without a host in it or in `?host=` (a socket directory:
 * `postgres://app@/db?host=/cloudsql/…`), and in `pgEnv` mode a missing `PGHOST` or `PGDATABASE`.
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
      source: 'pg-env',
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
  // The URL parser refuses a user without a host; node-postgres takes the host from the query.
  const noHost = /^postgres(?:ql)?:\/\/[^/?#@]*@(?=[/?#]|$)/i;
  if (noHost.test(value) && !/[?&]host=[^&]/.test(value)) {
    throw new CliUsageError(
      `${name} has no host after the "@": name it, or give a socket directory as ?host=/…`,
    );
  }
  const parsable = value.replace(noHost, '$&localhost');
  const problem = postgresUrlProblem(name, parsable);
  if (problem !== null) {
    throw new CliUsageError(problem);
  }
  const url = new URL(parsable);
  // The order of node-postgres: the query wins over the authority.
  const port = Number(url.searchParams.get('port') || url.port || env.PGPORT || '5432');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new CliUsageError(`${name} has an invalid port`);
  }
  return {
    config: { connectionString: value, application_name: applicationName },
    source: name,
  };
}

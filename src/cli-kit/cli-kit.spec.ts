import { classifyConnectError } from './classify-connect-error';
import { CliUsageError } from './cli-usage.error';
import { connectionFromEnv } from './connection-from-env';
import { createScrubber } from './create-scrubber';
import { errorText } from './error-text';
import { EXIT_CODE } from './exit-code.constant';
import { logLine } from './log-line';

/**
 * This package's part of cli-kit: the connection rules, the classifier, error text, log lines. The part shared
 * verbatim with the other packages (scrubber, secret forms, atomic file) is in shared-kit.spec.ts.
 */
describe('cli-kit', () => {
  const PASSWORD = "P:/?#[]@!$&'()*+,;=%-0123abcd";
  const URL_ = `postgres://app:${encodeURIComponent(PASSWORD)}@db:5432/app`;

  it('a JSON log line is scrubbed BEFORE serialising: the escaped form of a quote or a backslash survives otherwise', () => {
    const password = 'Ab"Cd\\Ef9x';
    // A scrubber that knows only the raw form: the line must not depend on the JSON-escaped forms.
    const scrub = createScrubber([password]);
    const line = logLine(
      'json',
      'pg-migrate',
      'error',
      `database "${password}" does not exist`,
      new Date(0),
      scrub,
    );
    expect(line).not.toContain('Ef9x');
    expect(JSON.parse(line)).toEqual({
      ts: '1970-01-01T00:00:00.000Z',
      level: 'error',
      tool: 'pg-migrate',
      msg: 'database "***" does not exist',
    });
    expect(logLine('text', 'pg-migrate', 'info', `x ${password} y`, new Date(0), scrub)).toBe('x *** y');
  });

  it.each([
    [{}, 'not set'],
    [{ DATABASE_URL: '' }, 'is empty'],
    [{ DATABASE_URL: '  ' }, 'is empty'],
    [{ DATABASE_URL: 'mysql://u:p@h/db' }, 'must start with postgres://'],
    [{ DATABASE_URL: 'u:p@h/db' }, 'must start with postgres://'],
    [{ DATABASE_URL: 'postgres://u:p@h:badport/db' }, 'not a valid URL'],
    [{ DATABASE_URL: 'postgres://u:5544/p@h/db' }, 'after the host part'],
  ])('%p is refused (%s), the value not echoed', (env, message) => {
    let thrown: unknown;
    try {
      connectionFromEnv(env, { urlEnv: undefined, pgEnv: false }, 'tool');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as Error).message).toContain(message);
    expect((thrown as Error).message).not.toMatch(/:p@|badport|5544/);
  });

  it('the driver config and the source; --url-env and --pg-env are checked before anything is contacted', () => {
    expect(connectionFromEnv({ DATABASE_URL: URL_ }, { urlEnv: undefined, pgEnv: false }, 'tool')).toEqual({
      config: { connectionString: URL_, application_name: 'tool' },
      source: 'DATABASE_URL',
    });
    expect(() => connectionFromEnv({}, { urlEnv: 'postgres://x', pgEnv: false }, 'tool')).toThrow('the NAME');
    expect(() => connectionFromEnv({ PGDATABASE: 'x' }, { urlEnv: undefined, pgEnv: true }, 'tool')).toThrow(
      'PGHOST',
    );
  });

  it.each([
    ['28P01', 'auth', false],
    ['42501', 'auth', false],
    ['3D000', 'database-missing', false],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls', false],
    ['CERT_NOT_YET_VALID', 'tls', false],
    ['HOSTNAME_MISMATCH', 'tls', false],
    ['ERR_SSL_WRONG_VERSION_NUMBER', 'tls', false],
    ['ENOENT', 'tls', false],
    ['ERR_SOCKET_BAD_PORT', 'other', false],
    ['42704', 'other', false],
    ['22023', 'other', false],
    ['55P02', 'other', false],
    ['ENOTFOUND', 'dns', true],
    ['ECONNREFUSED', 'refused', true],
    ['ETIMEDOUT', 'timeout', true],
    ['57P03', 'starting-up', true],
    ['53300', 'too-many-connections', true],
    ['XX000', 'other', true],
  ])('a connect error with code %s (as the cause): %s, retryable %p', (code, reason, retryable) => {
    const wrapped = new Error('Database unreachable', { cause: Object.assign(new Error('x'), { code }) });
    expect(classifyConnectError(wrapped)).toEqual(expect.objectContaining({ reason, retryable }));
  });

  it('no password given (a driver error without a code): auth, not retried; a socket not created yet is retried', () => {
    for (const message of [
      'SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string',
      'SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a non-empty string',
    ]) {
      expect(classifyConnectError(new Error(message))).toMatchObject({ reason: 'auth', retryable: false });
    }
    const socket = Object.assign(new Error('connect ENOENT /tmp/.s.PGSQL.5432'), {
      code: 'ENOENT',
      syscall: 'connect',
    });
    expect(classifyConnectError(socket)).toMatchObject({ reason: 'other', retryable: true });
  });

  it('a URL without a host: accepted with ?host= (a socket directory), refused without it; the port of the query wins', () => {
    const read = (url: string) =>
      connectionFromEnv({ DATABASE_URL: url }, { urlEnv: undefined, pgEnv: false }, 'tool');
    const socket = 'postgres://app@/db?host=/cloudsql/p:r:i';
    expect(read(socket).config.connectionString).toBe(socket);
    expect(() => read('postgres://app@/db')).toThrow('no host after the "@"');
    expect(() => read('postgres://app@h:5432/db?port=70000')).toThrow('invalid port');
    expect(() => read('postgres://app@h/db?port=6432')).not.toThrow();
  });

  it('errorText: fields only, causes walked, a stack only with debug', () => {
    const inner = Object.assign(new Error('duplicate key'), { detail: 'Key (id)=(1)', hint: 'fix it' });
    const outer = new Error('Migrations not applied', { cause: inner });
    expect(errorText(outer, false)).toBe(
      'Migrations not applied\ncause: duplicate key\ndetail: Key (id)=(1)\nhint: fix it',
    );
    expect(errorText(outer, true)).toMatch(/\n\s+at /);
    expect(errorText('plain', false)).toBe('plain');
  });

  it('errorText of a URL parse error does not carry the input (Node.js keeps it on error.input)', () => {
    let parseError: unknown;
    try {
      new URL('postgres://u:Sekr3tToken@h:badport/db');
    } catch (error) {
      parseError = error;
    }
    expect((parseError as { input?: string }).input).toContain('Sekr3tToken');
    expect(errorText(parseError, true)).not.toContain('Sekr3tToken');
  });

  it('the exit codes: distinct, below 126, findings is not 1, frozen', () => {
    const codes = Object.values(EXIT_CODE);
    expect(new Set(codes).size).toBe(codes.length);
    expect(Math.max(...codes)).toBeLessThan(126);
    expect(EXIT_CODE.findings).not.toBe(1);
    expect(Object.isFrozen(EXIT_CODE)).toBe(true);
  });
});

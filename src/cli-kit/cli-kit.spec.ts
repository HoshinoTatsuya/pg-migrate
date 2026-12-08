import { classifyConnectError } from './classify-connect-error';
import { CliUsageError } from './cli-usage.error';
import { connectionFromEnv } from './connection-from-env';
import { createScrubber } from './create-scrubber';
import { errorText } from './error-text';
import { EXIT_CODE } from './exit-code.constant';
import { looksLikeConnectionString } from './looks-like-connection-string';
import { secretsFromEnv } from './secrets-from-env';
import { secretsOfConnectionString } from './secrets-of-connection-string';

/** The shared CLI conventions: test vectors for the scrubber, the connection rules and the classifier. */
describe('cli-kit', () => {
  const PASSWORD = "P:/?#[]@!$&'()*+,;=%-0123abcd";
  const URL_ = `postgres://app:${encodeURIComponent(PASSWORD)}@db:5432/app`;

  it('the scrubber removes the password raw, percent-encoded and decoded, and the whole URL', () => {
    const scrub = createScrubber(secretsFromEnv({ DATABASE_URL: URL_ }, ['DATABASE_URL'], []));
    for (const form of [PASSWORD, encodeURIComponent(PASSWORD), URL_]) {
      expect(scrub(`before ${form} after`)).not.toContain('0123abcd');
    }
    expect(scrub('nothing secret here')).toBe('nothing secret here');
  });

  it('secrets of strings that do not parse: no scheme, a bad port, query and DSN passwords, PGPASSWORD', () => {
    const forms = [
      'u:Sekr3tToken@h/db',
      'postgres://u:Sekr3tToken@h:badport/db',
      'postgres://u@h/db?password=Sekr3tToken',
      'host=h password=Sekr3tToken',
    ];
    for (const form of forms) {
      // The scheme-less misparse fragment (pg reads `ekr3tToken@h/db` as the database name) cannot be scrubbed:
      // that is why the CLI refuses a URL without a scheme before the driver sees it.
      expect(createScrubber(secretsOfConnectionString(form))('x Sekr3tToken y')).toBe('x *** y');
    }
    expect(createScrubber(secretsFromEnv({ PGPASSWORD: 'p w' }, [], []))('p%20w and p w')).toBe(
      '*** and ***',
    );
  });

  it('an empty secret is not a secret (it would match everywhere)', () => {
    expect(createScrubber(['', 'x'])('a x b')).toBe('a *** b');
    expect(createScrubber([''])('text')).toBe('text');
  });

  it('connection strings on the command line are recognised', () => {
    expect(
      ['postgres://u:p@h/db', 'host=h password=p', 'x?password=y'].map(looksLikeConnectionString),
    ).toEqual([true, true, true]);
    expect(['--folder', './drizzle', 'billing:schema-migrations'].map(looksLikeConnectionString)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it.each([
    [{}, 'not set'],
    [{ DATABASE_URL: '' }, 'is empty'],
    [{ DATABASE_URL: '  ' }, 'is empty'],
    [{ DATABASE_URL: 'mysql://u:p@h/db' }, 'must start with postgres://'],
    [{ DATABASE_URL: 'u:p@h/db' }, 'must start with postgres://'],
    [{ DATABASE_URL: 'postgres://u:p@h:badport/db' }, 'not a valid URL'],
  ])('%p is refused (%s), the value not echoed', (env, message) => {
    let thrown: unknown;
    try {
      connectionFromEnv(env, { urlEnv: undefined, pgEnv: false }, 'tool');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliUsageError);
    expect((thrown as Error).message).toContain(message);
    expect((thrown as Error).message).not.toMatch(/:p@|badport/);
  });

  it('the display has host, port, database, user and the source, never the password', () => {
    const { display, config } = connectionFromEnv(
      { DATABASE_URL: URL_ },
      { urlEnv: undefined, pgEnv: false },
      'tool',
    );
    expect(display).toEqual({ host: 'db', port: 5432, database: 'app', user: 'app', source: 'DATABASE_URL' });
    expect(config).toEqual({ connectionString: URL_, application_name: 'tool' });
    expect(() => connectionFromEnv({}, { urlEnv: 'postgres://x', pgEnv: false }, 'tool')).toThrow('the NAME');
    expect(() => connectionFromEnv({ PGDATABASE: 'x' }, { urlEnv: undefined, pgEnv: true }, 'tool')).toThrow(
      'PGHOST',
    );
  });

  it.each([
    ['28P01', 'auth', false],
    ['3D000', 'database-missing', false],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls', false],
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

  it('a connection string on the command line is a secret even before it is refused', () => {
    const scrub = createScrubber(secretsFromEnv({}, [], ['migrate', 'postgres://u:Sekr3tToken@h/db']));
    expect(scrub('unexpected argument "postgres://u:Sekr3tToken@h/db"; Sekr3tToken')).toBe(
      'unexpected argument "***"; ***',
    );
  });

  it('the exit codes: distinct, below 126, findings is not 1, frozen', () => {
    const codes = Object.values(EXIT_CODE);
    expect(new Set(codes).size).toBe(codes.length);
    expect(Math.max(...codes)).toBeLessThan(126);
    expect(EXIT_CODE.findings).not.toBe(1);
    expect(Object.isFrozen(EXIT_CODE)).toBe(true);
  });
});

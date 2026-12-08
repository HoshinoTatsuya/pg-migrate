import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CliUsageError } from './cli-usage.error';
import { createScrubber } from './create-scrubber';
import { looksLikeConnectionString } from './looks-like-connection-string';
import { openAtomicFile } from './open-atomic-file';
import { postgresUrlProblem } from './postgres-url-problem';
import { secretForms } from './secret-forms';

// The temporary report name is random; one test plants a file at it, so the bytes are fixed there.
const fixedBytes = { on: false };
jest.mock('node:crypto', () => {
  const actual = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomBytes: (size: number) => (fixedBytes.on ? Buffer.alloc(size, 0xab) : actual.randomBytes(size)),
  };
});

/**
 * The part of cli-kit shared verbatim between the packages that ship a CLI (shared-files.txt): the scrubber
 * and its secret forms, the connection-string checks and the atomic report file. The same spec runs in each
 * package, so a copy that drifts fails in both.
 */
describe('shared cli-kit', () => {
  const TOKEN = 'Tok3n0123abcd';
  const PASSWORD = `P:/?#[]@!$&'()*+,;="\\%-${TOKEN}`;
  const URL_ = `postgres://app:${encodeURIComponent(PASSWORD)}@db:5432/app`;
  const scrubOf = (env: Record<string, string>, names: string[] = ['DATABASE_URL'], argv: string[] = []) =>
    createScrubber(secretForms(env, names, argv));

  it('the password raw, percent-encoded, decoded, JSON-escaped, and the whole URL are removed', () => {
    const scrub = scrubOf({ DATABASE_URL: URL_ });
    for (const form of [
      PASSWORD,
      encodeURIComponent(PASSWORD),
      URL_,
      JSON.stringify(PASSWORD),
      JSON.stringify({ msg: `database "${PASSWORD}" does not exist` }),
      // A database named like the password, read from the URL path by node-postgres (decodeURI: reserved
      // characters stay encoded) and repeated by the server.
      `database "${decodeURI(encodeURIComponent(PASSWORD))}" does not exist`,
      JSON.stringify(`database "${decodeURI(encodeURIComponent(PASSWORD))}" does not exist`),
    ]) {
      expect(scrub(`before ${form} after`)).not.toContain(TOKEN);
    }
    expect(scrub('nothing secret here')).toBe('nothing secret here');
  });

  it('PGPASSWORD with a quote and a backslash: raw and JSON-escaped forms', () => {
    const scrub = scrubOf({ PGPASSWORD: `Ab"Cd\\Ef${TOKEN}` }, []);
    expect(scrub(`x Ab"Cd\\Ef${TOKEN} y`)).toBe('x *** y');
    expect(scrubOf({ PGPASSWORD: PASSWORD }, [])(`x ${decodeURI(encodeURIComponent(PASSWORD))} y`)).toBe(
      'x *** y',
    );
    expect(scrub(JSON.stringify(`x Ab"Cd\\Ef${TOKEN} y`))).toBe('"x *** y"');
  });

  it('a password that looks like a port and a path (an unencoded "/"): every "@" is a candidate', () => {
    for (const password of [`5544/${TOKEN}`, `5544?${TOKEN}`, `5544#${TOKEN}`]) {
      const scrub = scrubOf({ DATABASE_URL: `postgres://app:${password}@127.0.0.1:5432/app` });
      expect(scrub(`connecting to app:${password}@127.0.0.1 and ${password}`)).not.toContain(TOKEN);
    }
  });

  it('strings that do not parse as a URL still give their password: no scheme, a bad port, query and DSN forms', () => {
    for (const value of [
      `u:${TOKEN}@h/db`,
      `postgres://u:${TOKEN}@h:badport/db`,
      `postgres://u@h/db?password=${TOKEN}`,
      `postgres://u@h/db?sslpassword=${TOKEN}&password=${TOKEN}`,
      `host=h password=${TOKEN}`,
      `host=h password='${TOKEN}'`,
    ]) {
      expect(scrubOf({ DATABASE_URL: value })(`x ${TOKEN} y`)).toBe('x *** y');
    }
  });

  it('a connection string on the command line is a secret before it is refused; other tokens are not', () => {
    const scrub = scrubOf({}, [], ['migrate', `postgres://u:${TOKEN}@h/db`, '--folder', 'drizzle']);
    expect(scrub(`unexpected "postgres://u:${TOKEN}@h/db"; ${TOKEN}; drizzle`)).toBe(
      'unexpected "***"; ***; drizzle',
    );
  });

  it('an empty secret is not a secret (it would match everywhere); the forms are longest first', () => {
    expect(createScrubber(['', 'x'])('a x b')).toBe('a *** b');
    expect(createScrubber([''])('text')).toBe('text');
    expect(secretForms({ DATABASE_URL: '' }, ['DATABASE_URL'], [])).toEqual([]);
    const forms = secretForms({ DATABASE_URL: URL_ }, ['DATABASE_URL'], []);
    expect(forms).toContain(URL_);
    expect([...forms].sort((a, b) => b.length - a.length)).toEqual(forms);
  });

  it('connection strings on the command line are recognised, paths and plain values are not', () => {
    expect(
      [
        'postgres://u:p@h/db',
        'host=h password=p',
        'x?password=y',
        'host=h sslpassword=p',
        'u:p@h/db',
        'u:pa/ss@h/db',
        'u:pa\\ss@h/db',
        'u:@h',
      ].map(looksLikeConnectionString),
    ).toEqual([true, true, true, true, true, true, true, true]);
    expect(
      [
        '--folder',
        './drizzle',
        'billing:schema-migrations',
        'C:\\work\\@scope\\scope.json',
        'C:/work/@scope/scope.json',
        'packages/@app/scope.json',
        'a@b',
      ].map(looksLikeConnectionString),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it.each([
    ['mysql://u:p@h/db', 'must start with postgres://'],
    ['u:p@h/db', 'must start with postgres://'],
    ['postgres://u:p@h:badport/db', 'not a valid URL'],
    ['postgres://app:5544/xy@127.0.0.1:5432/app', 'an "@" after the host part'],
    ['postgres://app:5544?xy@127.0.0.1:5432/app', 'an "@" after the host part'],
    ['postgres://app:5544#xy@127.0.0.1:5432/app', 'an "@" after the host part'],
    ['postgres://app:pa?ss@127.0.0.1:5432/app', 'not a valid URL'],
    ['postgres://u@h/db?sslrootcert=/a@b', 'an "@" after the host part'],
  ])('postgresUrlProblem refuses %s (%s) without the value', (value, message) => {
    const problem = postgresUrlProblem('DATABASE_URL', value);
    expect(problem).toContain(message);
    expect(problem).not.toMatch(/:p@|badport|5544|xy@|pa\?ss|a@b/);
  });

  it.each([
    'postgres://u:p@h/db',
    'postgresql://u:p%2F%3F%23%40@h:5432/db?sslmode=require',
    'postgres://u:p@ss@h/db',
    'postgres://h/db',
    'postgres://u@h',
  ])('postgresUrlProblem accepts %s', (value) => {
    expect(postgresUrlProblem('DATABASE_URL', value)).toBeNull();
  });

  describe('openAtomicFile', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'cli-kit-'));
    });
    afterEach(() => {
      fixedBytes.on = false;
      rmSync(dir, { recursive: true, force: true });
    });
    const refusal = (path: string): unknown => {
      try {
        openAtomicFile(path, '--json-file').discard();
      } catch (error) {
        return error;
      }
      return undefined;
    };

    it('writes the whole content by rename and leaves no temporary file', () => {
      const file = openAtomicFile(join(dir, 'r.json'), '--json-file');
      expect(readdirSync(dir)).toHaveLength(1);
      file.write('{"a":1}\n');
      expect(readFileSync(join(dir, 'r.json'), 'utf8')).toBe('{"a":1}\n');
      expect(readdirSync(dir)).toEqual(['r.json']);
    });

    it('an existing directory at the path is a usage error at open, not a lost report at the end', () => {
      mkdirSync(join(dir, 'adir'));
      const error = refusal(join(dir, 'adir'));
      expect(error).toBeInstanceOf(CliUsageError);
      expect((error as Error).message).toContain('is a directory');
      expect(readdirSync(dir)).toEqual(['adir']);
    });

    it('a missing directory is a usage error at open', () => {
      const error = refusal(join(dir, 'no', 'such', 'r.json'));
      expect(error).toBeInstanceOf(CliUsageError);
      expect((error as Error).message).toContain('cannot write there (ENOENT)');
    });

    it('a planted symlink at the temporary name is not followed (wx)', () => {
      fixedBytes.on = true;
      const victim = join(dir, 'victim.txt');
      writeFileSync(victim, 'untouched');
      symlinkSync(victim, join(dir, `.r.json.${process.pid}.${'ab'.repeat(4)}.tmp`));
      const error = refusal(join(dir, 'r.json'));
      expect(error).toBeInstanceOf(CliUsageError);
      expect((error as Error).message).toContain('(EEXIST)');
      expect(readFileSync(victim, 'utf8')).toBe('untouched');
    });

    it('a rename that fails at the end throws and removes the temporary file', () => {
      const file = openAtomicFile(join(dir, 'late'), '--json-file');
      mkdirSync(join(dir, 'late', 'inside'), { recursive: true });
      expect(() => file.write('x')).toThrow();
      expect(readdirSync(dir)).toEqual(['late']);
      expect(existsSync(join(dir, 'late', 'inside'))).toBe(true);
    });
  });
});

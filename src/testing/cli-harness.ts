import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from 'pg';

import { DRIZZLE_LINE } from '../constants/drizzle-line.constant';
import type { CliReport } from './cli-report.type';
import { TEST_DRIZZLE_LINE } from './drizzle-line';
import { dropDatabase } from './drop-database';

/**
 * The built `pg-migrate` CLI, installed the way a project installs it, run as a child process against a real
 * Postgres. `beforeAll`: the built `dist/` (refused when older than `src/`: run `pnpm build`) is copied into
 * `<project>/node_modules/@hoshinotatsuya/pg-migrate`, with `drizzle-orm` of this jest run's line and `pg`
 * linked next to it, and a login role is created whose password has reserved URL characters and a unique hex
 * token (and `"` and `\`, which JSON escapes). `beforeEach`: a database owned by that role.
 *
 * EVERY run checks that the token (the password in every encoding contains it unchanged) appears neither in
 * stdout nor in stderr nor in any report file the test names: the leak check covers every path the suite
 * exercises, not one dedicated test.
 */
export const cliHarness = (adminUrl: string | undefined) => {
  const ROOT = join(__dirname, '..', '..');
  const token = randomBytes(8).toString('hex');
  // Not derived from the token: the role name is printed on purpose (user), the password never.
  const role = `cli_${randomBytes(6).toString('hex')}`;
  // `"` and `\` change inside a JSON string: a scrubber run over serialised JSON would miss the raw form.
  const password = `P:/?#[]@!$&'()*+,;="\\%-${token}`;
  const otherLine = TEST_DRIZZLE_LINE === DRIZZLE_LINE.v1 ? DRIZZLE_LINE.v045 : DRIZZLE_LINE.v1;
  const drizzleOf = (line: string): string =>
    realpathSync(
      line === DRIZZLE_LINE.v1
        ? join(ROOT, 'test-deps', 'drizzle-1', 'node_modules', 'drizzle-orm')
        : join(ROOT, 'node_modules', 'drizzle-orm'),
    );
  const state = {
    /** The project the CLI is installed in (its cwd). */
    project: '',
    cli: '',
    database: '',
    /** The role's URL with the password percent-encoded. */
    url: '',
    /** The same URL without the password (for PGPASSWORD). */
    urlWithoutPassword: '',
    /** A superuser URL to the test database. */
    adminDbUrl: '',
    token,
    password,
    role,
    otherLine,
    cleanup: [] as string[],
  };
  const children = new Set<ChildProcess>();

  const newestSource = (dir: string): number =>
    readdirSync(dir, { withFileTypes: true }).reduce((newest, entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return entry.name === 'testing' ? newest : Math.max(newest, newestSource(path));
      }
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
        ? Math.max(newest, statSync(path).mtimeMs)
        : newest;
    }, 0);

  /** A project folder with pg-migrate installed and drizzle-orm of `line` (none when `line` is undefined). */
  const install = (line: string | undefined): string => {
    const project = mkdtempSync(join(tmpdir(), 'pg-migrate-cli-'));
    state.cleanup.push(project);
    const pkg = join(project, 'node_modules', '@hoshinotatsuya', 'pg-migrate');
    mkdirSync(pkg, { recursive: true });
    cpSync(join(ROOT, 'dist'), join(pkg, 'dist'), { recursive: true });
    cpSync(join(ROOT, 'schema'), join(pkg, 'schema'), { recursive: true });
    copyFileSync(join(ROOT, 'package.json'), join(pkg, 'package.json'));
    if (line !== undefined) {
      symlinkSync(drizzleOf(line), join(project, 'node_modules', 'drizzle-orm'), 'dir');
    }
    symlinkSync(realpathSync(join(ROOT, 'node_modules', 'pg')), join(project, 'node_modules', 'pg'), 'dir');
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'cli-spec-project', private: true }));
    return project;
  };

  /** A project folder with only drizzle-orm of `line` (a project the installed CLI is pointed at). */
  const projectWith = (line: string): string => {
    const project = mkdtempSync(join(tmpdir(), 'pg-migrate-cli-project-'));
    state.cleanup.push(project);
    mkdirSync(join(project, 'node_modules'));
    symlinkSync(drizzleOf(line), join(project, 'node_modules', 'drizzle-orm'), 'dir');
    return project;
  };

  const admin = async <T>(url: string, work: (client: Client) => Promise<T>): Promise<T> => {
    const client = new Client({ connectionString: url });
    client.on('error', () => undefined);
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end().catch(() => undefined);
    }
  };

  beforeAll(async () => {
    const built = join(ROOT, 'dist', 'cli', 'pg-migrate.js');
    if (!existsSync(built) || statSync(built).mtimeMs < newestSource(join(ROOT, 'src'))) {
      throw new Error('dist/cli/pg-migrate.js is missing or older than src/: run pnpm build first');
    }
    state.project = install(TEST_DRIZZLE_LINE);
    state.cli = join(
      state.project,
      'node_modules',
      '@hoshinotatsuya',
      'pg-migrate',
      'dist',
      'cli',
      'pg-migrate.js',
    );
    await admin(adminUrl as string, async (client) => {
      await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
    });
  });

  afterAll(async () => {
    for (const child of children) {
      child.kill('SIGKILL');
    }
    await admin(adminUrl as string, async (client) => {
      await client.query(`DROP ROLE IF EXISTS ${role}`);
    }).catch(() => undefined);
    for (const dir of state.cleanup.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    state.database = `cli_${randomBytes(8).toString('hex')}`;
    await admin(adminUrl as string, async (client) => {
      await client.query(`CREATE DATABASE ${state.database} OWNER ${role}`);
    });
    const base = new URL(adminUrl as string);
    const host = `${base.hostname}:${base.port || '5432'}`;
    state.url = `postgres://${role}:${encodeURIComponent(password)}@${host}/${state.database}`;
    state.urlWithoutPassword = `postgres://${role}@${host}/${state.database}`;
    base.pathname = `/${state.database}`;
    state.adminDbUrl = base.toString();
  });

  afterEach(async () => {
    for (const child of children) {
      child.kill('SIGKILL');
    }
    await admin(adminUrl as string, (client) => dropDatabase(client, state.database));
  });

  /** A run of the CLI: the child, its output so far, and its end (leak-checked). */
  const start = (
    args: readonly string[],
    options: { env?: Record<string, string>; cwd?: string; cli?: string; files?: readonly string[] } = {},
  ) => {
    const env = options.env ?? { DATABASE_URL: state.url };
    const child = spawn(process.execPath, [options.cli ?? state.cli, ...args], {
      cwd: options.cwd ?? state.project,
      env: { PATH: process.env.PATH ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    const output = { stdout: '', stderr: '' };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      output.stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      output.stderr += chunk;
    });
    const done = new Promise<{ code: number | null; stdout: string; stderr: string; report: CliReport }>(
      (resolve, reject) => {
        const killer = setTimeout(() => child.kill('SIGKILL'), 50_000);
        child.on('close', (code) => {
          clearTimeout(killer);
          children.delete(child);
          const leaks = [
            ['stdout', output.stdout],
            ['stderr', output.stderr],
            ...(options.files ?? [])
              .filter((file) => existsSync(file))
              .map((file) => [file, readFileSync(file, 'utf8')]),
          ].filter(([, text]) => (text as string).includes(token));
          if (leaks.length > 0) {
            reject(new Error(`the password token leaked into: ${leaks.map(([where]) => where).join(', ')}`));
            return;
          }
          let report: CliReport;
          try {
            report = JSON.parse(output.stdout) as CliReport;
          } catch {
            report = undefined as unknown as CliReport;
          }
          resolve({ code, stdout: output.stdout, stderr: output.stderr, report });
        });
      },
    );
    return { child, output, done };
  };

  return {
    state,
    install,
    projectWith,
    start,
    run: (...params: Parameters<typeof start>) => start(...params).done,
    /** A query on the test database as the superuser. */
    query: (sql: string, values: unknown[] = []) =>
      admin(state.adminDbUrl, async (client) => (await client.query(sql, values)).rows),
  };
};

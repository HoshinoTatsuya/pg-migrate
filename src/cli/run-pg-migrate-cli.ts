import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { Client } from 'pg';
import type { AtomicFile } from '../cli-kit/atomic-file.type';
import { classifyConnectError } from '../cli-kit/classify-connect-error';
import { CliUsageError } from '../cli-kit/cli-usage.error';
import type { ConnectionDisplay } from '../cli-kit/connection-display.type';
import { connectionFromEnv } from '../cli-kit/connection-from-env';
import { createScrubber } from '../cli-kit/create-scrubber';
import { ENV_NAME } from '../cli-kit/env-name.constant';
import { errorText } from '../cli-kit/error-text';
import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { logLine } from '../cli-kit/log-line';
import { looksLikeConnectionString } from '../cli-kit/looks-like-connection-string';
import { openAtomicFile } from '../cli-kit/open-atomic-file';
import { scrubDeep } from '../cli-kit/scrub-deep';
import { secretForms } from '../cli-kit/secret-forms';
import { MIGRATE_DEFAULTS } from '../constants/migrate-defaults.constant';
import { MIGRATION_PHASE } from '../constants/migration-phase.constant';
import { REFUSAL_REASON } from '../constants/refusal-reason.constant';
import { TIMER_LIMIT } from '../constants/timer-limit.constant';
import { RefusalError } from '../refusal.error';
import { resolveMigrateSettings } from '../resolve-migrate-settings';
import type { MigrateOptions } from '../types/migrate-options.type';
import type { MigrationPhase } from '../types/migration-phase.type';
import { chooseDrizzle } from './choose-drizzle';
import { closeClient } from './close-client';
import type { DrizzleChoice } from './drizzle-choice.type';
import { findPackageUp } from './find-package-up';
import { parseMs } from './parse-ms';
import type { PgMigrateCliIo } from './pg-migrate-cli-io.type';
import type { PgMigrateCommand } from './pg-migrate-command.type';
import { pgMigrateHelp } from './pg-migrate-help';
import { PG_MIGRATE_OPTIONS } from './pg-migrate-options.constant';
import { reportError } from './report-error';
import type { ReportError } from './report-error.type';
import { runErrorVerdict } from './run-error-verdict';
import { safeEcho } from './safe-echo';
import { stepJson } from './step-json';
import { stepLine } from './step-line';

/**
 * The `pg-migrate` CLI: `migrate`, `plan`, `drift` over a drizzle-kit migrations folder. Returns the exit code
 * (`EXIT_CODE`); the bin is a thin shell around it.
 *
 * Order: a lenient parse learns only the output settings (so even a usage error gets its JSON document), the
 * scrubber is built from the environment before anything can fail, a connection string anywhere on the command
 * line is refused unseen, then the strict parse, the flags, the library's own option check, the folder, the
 * report file, the connection settings, the drizzle-orm check, and only then the library is loaded and the
 * database contacted. Every byte to stdout, stderr and the report file passes the scrubber.
 *
 * Signals: in migrate the first SIGINT/SIGTERM aborts the run's signal (the lock wait stops at once, a running
 * step ends, the next one does not start: exit 8; after the last step there is nothing left to stop: exit 0 with
 * the signal in the report); the second terminates the session from a second connection and destroys the socket
 * (the server rolls the running transaction back and frees the lock: exit 7, the outcome of that step is
 * unknown). plan and drift only read: the first signal stops them at once (exit 8).
 */
export async function runPgMigrateCli(argv: readonly string[], io: PgMigrateCliIo): Promise<number> {
  const started = io.now();
  const lenient = parseArgs({
    args: [...argv],
    strict: false,
    allowPositionals: true,
    options: {
      'url-env': { type: 'string' },
      format: { type: 'string' },
      json: { type: 'boolean' },
      'json-file': { type: 'string' },
      'log-format': { type: 'string' },
      debug: { type: 'boolean' },
    },
  });
  const loose = lenient.values as Record<string, unknown>;
  const urlEnvName = typeof loose['url-env'] === 'string' ? loose['url-env'] : undefined;
  const scrub = createScrubber(
    secretForms(
      io.env,
      ['DATABASE_URL', ...(urlEnvName !== undefined && ENV_NAME.test(urlEnvName) ? [urlEnvName] : [])],
      argv,
    ),
  );
  const json = loose.json === true || loose.format === 'json';
  const logFormat = loose['log-format'] === 'json' ? 'json' : 'text';
  const debug = loose.debug === true;
  const first = lenient.positionals[0];
  const command: PgMigrateCommand | null =
    first === 'migrate' || first === 'plan' || first === 'drift' ? first : null;
  const log = (level: 'info' | 'warn' | 'error', message: string): void => {
    io.stderr(`${logLine(logFormat, 'pg-migrate', level, message, io.now(), scrub)}\n`);
  };
  const state: {
    connection: ConnectionDisplay | null;
    drizzle: Omit<DrizzleChoice, 'path'> | null;
    folder: string | null;
    journal: { schema: string; table: string; upgraded: boolean } | null;
    lockKey: string | null;
    lockKeyHash: string | null;
    applied: Record<string, unknown>[];
    deferred: string[];
    failedStep: Record<string, unknown> | null;
    signal: string | null;
    plan: unknown;
    pending: number | null;
    drift: unknown;
  } = {
    connection: null,
    drizzle: null,
    folder: null,
    journal: null,
    lockKey: null,
    lockKeyHash: null,
    applied: [],
    deferred: [],
    failedStep: null,
    signal: null,
    plan: null,
    pending: null,
    drift: null,
  };
  let reportFile: AtomicFile | undefined;

  const finish = (
    exitCode: number,
    outcome: string,
    changed: boolean | null,
    error: ReportError | null,
  ): number => {
    if (json || reportFile !== undefined) {
      const byCommand =
        command === 'plan'
          ? { journal: state.journal, pending: state.pending, plan: state.plan }
          : command === 'drift'
            ? { journal: state.journal, drift: state.drift }
            : {
                journal: state.journal,
                lockKey: state.lockKey,
                lockKeyHash: state.lockKeyHash,
                applied: state.applied,
                deferred: state.deferred,
                failedStep: state.failedStep,
              };
      const document = {
        schemaVersion: 1,
        tool: 'pg-migrate',
        toolVersion: io.toolVersion,
        command,
        outcome,
        exitCode,
        changed,
        startedAt: started.toISOString(),
        durationMs: Math.max(0, io.now().getTime() - started.getTime()),
        connection: state.connection,
        drizzle: state.drizzle,
        folder: state.folder,
        ...byCommand,
        signal: state.signal,
        error,
      };
      const text = `${JSON.stringify(scrubDeep(document, scrub), null, 2)}\n`;
      if (json) {
        io.stdout(text);
      }
      try {
        reportFile?.write(text);
      } catch (writeError) {
        log(
          'error',
          `--json-file ${reportFile?.path ?? ''}: the report was not written (${errorText(writeError, false)}); the exit code is the run's`,
        );
      }
    }
    return exitCode;
  };
  const usage = (message: string): number => {
    log('error', `pg-migrate: ${message}`);
    log('error', 'run "pg-migrate --help" for the commands and options');
    return finish(
      EXIT_CODE.usage,
      'usage-error',
      false,
      reportError('usage-error', null, message, undefined),
    );
  };

  try {
    if (typeof loose['json-file'] === 'string') {
      reportFile = openAtomicFile(resolve(io.cwd, loose['json-file']), '--json-file');
    }
    if (argv.some((token) => looksLikeConnectionString(token))) {
      return usage(
        'a connection string on the command line is visible in the process list and CI logs; ' +
          'put it in DATABASE_URL (or --url-env NAME)',
      );
    }
    let parsed: ReturnType<
      typeof parseArgs<{
        args: string[];
        options: typeof PG_MIGRATE_OPTIONS.parse;
        allowPositionals: true;
        strict: true;
      }>
    >;
    try {
      parsed = parseArgs({
        args: [...argv],
        options: PG_MIGRATE_OPTIONS.parse,
        allowPositionals: true,
        strict: true,
      });
    } catch (error) {
      return usage(errorText(error, false));
    }
    const { values, positionals } = parsed;
    if (values.help === true) {
      reportFile?.discard();
      io.stdout(pgMigrateHelp(command ?? undefined));
      return EXIT_CODE.ok;
    }
    if (values.version === true) {
      reportFile?.discard();
      const drizzle = findPackageUp(io.ownDir, 'drizzle-orm');
      io.stdout(
        `${scrub(
          [
            `pg-migrate ${io.toolVersion}`,
            drizzle === undefined
              ? 'drizzle-orm: not found'
              : `drizzle-orm ${drizzle.version} (${drizzle.path})`,
            `Node.js ${io.nodeVersion}`,
          ].join('\n'),
        )}\n`,
      );
      return EXIT_CODE.ok;
    }
    if (positionals.length === 0) {
      return usage('a command is required: migrate, plan or drift');
    }
    if (command === null) {
      const echo = safeEcho(positionals[0] ?? '');
      return usage(`unknown command${echo === undefined ? '' : ` "${echo}"`}: migrate, plan or drift`);
    }
    if (positionals.length > 1) {
      const echo = safeEcho(positionals[1] ?? '');
      return usage(`unexpected argument${echo === undefined ? '' : ` "${echo}"`}`);
    }
    const allowed = new Set<string>([...PG_MIGRATE_OPTIONS.common, ...PG_MIGRATE_OPTIONS.byCommand[command]]);
    const foreign = Object.keys(values).filter((name) => !allowed.has(name));
    if (foreign.length > 0) {
      return usage(`${foreign.map((name) => `--${name}`).join(', ')}: not an option of ${command}`);
    }
    for (const flag of ['format', 'log-format'] as const) {
      const value = values[flag];
      if (value !== undefined && value !== 'text' && value !== 'json') {
        return usage(`--${flag} is text or json`);
      }
    }
    if (values.folder === undefined || values.folder === '') {
      return usage('--folder is required: the drizzle-kit output folder');
    }
    const folder = resolve(io.cwd, values.folder);
    state.folder = folder;
    if (!(statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false)) {
      return usage(`--folder ${folder}: not a directory`);
    }
    const projectDir = resolve(io.cwd, values['project-dir'] ?? '.');
    if (!(statSync(projectDir, { throwIfNoEntry: false })?.isDirectory() ?? false)) {
      return usage(`--project-dir ${projectDir}: not a directory`);
    }
    const connectTimeoutMs = parseMs('connect-timeout-ms', values['connect-timeout-ms']) ?? 60_000;
    if (connectTimeoutMs < 1 || connectTimeoutMs > TIMER_LIMIT.MAX_DELAY_MS) {
      return usage(`--connect-timeout-ms must be from 1 to ${TIMER_LIMIT.MAX_DELAY_MS}`);
    }
    const phase = values.phase;
    if (phase !== undefined && phase !== MIGRATION_PHASE.expand && phase !== MIGRATION_PHASE.contract) {
      return usage('--phase is expand or contract');
    }
    const journal = {
      ...(values['migrations-schema'] === undefined ? {} : { migrationsSchema: values['migrations-schema'] }),
      ...(values['migrations-table'] === undefined ? {} : { migrationsTable: values['migrations-table'] }),
    };
    state.journal = {
      schema: journal.migrationsSchema ?? MIGRATE_DEFAULTS.JOURNAL_SCHEMA,
      table: journal.migrationsTable ?? MIGRATE_DEFAULTS.JOURNAL_TABLE,
      upgraded: false,
    };
    let migrateOptions: Omit<MigrateOptions, 'log' | 'signal'> | undefined;
    if (command === 'migrate') {
      if (values['lock-key'] === undefined) {
        return usage(
          '--lock-key is required: one key per application sharing the database (the key of your current deploy script)',
        );
      }
      const attempts = parseMs('lock-timeout-attempts', values['lock-timeout-attempts']);
      const backoffMs = parseMs('lock-timeout-backoff-ms', values['lock-timeout-backoff-ms']);
      const numbers = {
        lockWaitMs: parseMs('lock-wait-ms', values['lock-wait-ms']),
        lockPollMs: parseMs('lock-poll-ms', values['lock-poll-ms']),
        lockTimeoutMs: parseMs('lock-timeout-ms', values['lock-timeout-ms']),
        noTransactionLockTimeoutMs: parseMs(
          'no-transaction-lock-timeout-ms',
          values['no-transaction-lock-timeout-ms'],
        ),
        statementTimeoutMs: parseMs('statement-timeout-ms', values['statement-timeout-ms']),
        idleInTransactionTimeoutMs: parseMs(
          'idle-in-transaction-timeout-ms',
          values['idle-in-transaction-timeout-ms'],
        ),
        slowMigrationMs: parseMs('slow-migration-ms', values['slow-migration-ms']),
      };
      migrateOptions = {
        lockKey: values['lock-key'],
        migrationsFolder: folder,
        ...journal,
        ...Object.fromEntries(Object.entries(numbers).filter(([, value]) => value !== undefined)),
        ...(values['lock-key-hash'] === undefined ? {} : { lockKeyHash: values['lock-key-hash'] as never }),
        ...(attempts === undefined && backoffMs === undefined
          ? {}
          : { lockTimeoutRetry: { attempts: attempts ?? 1, backoffMs: backoffMs ?? 0 } }),
        ...(values.schema === undefined ? {} : { schema: values.schema }),
        ...(values['invalid-index-schema'] === undefined
          ? {}
          : { invalidIndexSchemas: values['invalid-index-schema'] }),
        ...(values['ignore-invalid-index'] === undefined
          ? {}
          : { ignoreInvalidIndexes: values['ignore-invalid-index'] }),
        ...(values['cleanup-invalid-indexes'] === true ? { cleanupInvalidIndexes: true } : {}),
        ...(values['transaction-per-migration'] === true ? { transactionPerMigration: true } : {}),
        ...(phase === undefined ? {} : { phase: phase as MigrationPhase }),
        ...(values['allow-out-of-order'] === true ? { allowOutOfOrder: true } : {}),
      };
      try {
        // The library's own range rules, before anything is contacted: the CLI keeps no copy of them.
        resolveMigrateSettings({ ...migrateOptions, log: () => undefined });
      } catch (error) {
        if (error instanceof RefusalError && error.reason === REFUSAL_REASON.options) {
          return usage(error.message);
        }
        throw error;
      }
      state.lockKey = migrateOptions.lockKey;
      state.lockKeyHash = migrateOptions.lockKeyHash ?? 'hashtext';
    }
    const connection = connectionFromEnv(
      io.env,
      { urlEnv: values['url-env'], pgEnv: values['pg-env'] === true },
      'pg-migrate',
    );
    const drizzle = chooseDrizzle(projectDir, io.ownDir, io.toolVersion);
    state.drizzle = { version: drizzle.version, line: drizzle.line, from: drizzle.from };
    if (drizzle.from === 'pg-migrate') {
      log('info', `drizzle-orm ${drizzle.version} from the pg-migrate installation (the project has none)`);
    }
    const library = io.loadLibrary();

    const controller = new AbortController();
    let client: Client | undefined;
    let terminating: Promise<void> | undefined;
    // Destroying the socket alone does not stop the server: it notices the closed connection only when it next
    // writes to it, so a long statement (an UPDATE, a CREATE INDEX under ACCESS EXCLUSIVE) runs to its end after
    // the CLI exited, holding its locks and the migration lock. A second connection terminates the backend
    // first (pg_terminate_backend waits up to 5 s for it to end: the transaction is rolled back, the lock freed).
    const terminate = async (target: Client): Promise<void> => {
      const pid = (target as unknown as { processID?: unknown }).processID;
      let killer: Client | undefined;
      try {
        if (typeof pid !== 'number') {
          throw new Error('the backend pid of the session is unknown');
        }
        killer = await library.connectWithRetry(connection.config, 5_000, 1_000, () => undefined, {
          retryable: () => false,
        });
        const done = await killer.query<{ done: boolean }>(
          'SELECT pg_terminate_backend($1::int, 5000) AS done',
          [pid],
        );
        if (done.rows[0]?.done !== true) {
          throw new Error(`pg_terminate_backend(${pid}) did not confirm the end within 5 s`);
        }
        log(
          'warn',
          `the session (backend ${pid}) was terminated: its transaction is rolled back, its locks freed`,
        );
      } catch (error) {
        log(
          'error',
          `could not terminate the session from a second connection (${errorText(error, false)}): the server may ` +
            'keep running the current statement, holding its locks and the migration lock, until it ends',
        );
      } finally {
        if (killer !== undefined) {
          await closeClient(killer);
        }
        (
          target as unknown as { connection?: { stream?: { destroy?: () => void } } }
        ).connection?.stream?.destroy?.();
      }
    };
    const stopNow = (): void => {
      controller.abort(
        Object.assign(new Error(`${state.signal ?? 'a signal'} received`), { name: 'AbortError' }),
      );
      if (client !== undefined && terminating === undefined) {
        terminating = terminate(client);
      }
    };
    const offSignal = io.onSignal((signal) => {
      if (state.signal === null) {
        state.signal = signal;
        if (command !== 'migrate') {
          // plan and drift only read: nothing to finish, stop at once.
          log('warn', `${signal} received: stopping (${command} changes nothing)`);
          stopNow();
          return;
        }
        log('warn', `${signal} received: stopping after the current step (send it again to abort the step)`);
        controller.abort(Object.assign(new Error(`${signal} received`), { name: 'AbortError' }));
        return;
      }
      log(
        'warn',
        `${signal} received again: terminating the session from a second connection (the server rolls back a running transaction)`,
      );
      stopNow();
    });
    const offWarning = io.onWarning((warning) => {
      log(
        'warn',
        `warning: ${warning.name}: ${warning.message.split('\n').find((line) => line.trim() !== '') ?? ''}`,
      );
    });
    try {
      try {
        client = await library.connectWithRetry(
          connection.config,
          connectTimeoutMs,
          1_000,
          (line) => log('info', line),
          { signal: controller.signal, retryable: (error) => classifyConnectError(error).retryable },
        );
      } catch (error) {
        if (controller.signal.aborted) {
          log('error', `INTERRUPTED by ${state.signal ?? 'a signal'} before connecting (exit 8)`);
          return finish(
            EXIT_CODE.interrupted,
            'interrupted',
            false,
            reportError('interrupted', null, 'interrupted before connecting', undefined),
          );
        }
        const kind = classifyConnectError(error);
        const message = errorText(error, debug);
        log('error', `CANNOT CONNECT (exit 3, ${kind.reason}): ${message}`);
        if (kind.hint !== null) {
          log('error', `hint: ${kind.hint}`);
        }
        return finish(
          EXIT_CODE.connect,
          'connect-failed',
          false,
          reportError('connect-failed', kind.reason, message, error, kind.hint),
        );
      }
      // What the driver connected with, not a second reading of the URL: a parameter in the query wins over the rest.
      const shown: ConnectionDisplay = {
        host: client.host,
        port: client.port,
        database: client.database ?? '',
        user: client.user ?? '',
        source: connection.source,
      };
      state.connection = shown;
      log(
        'info',
        `connected to ${shown.host}:${shown.port}/${shown.database} as ${shown.user} (${shown.source}), ` +
          `drizzle-orm ${drizzle.version} (${drizzle.from})`,
      );
      if (command === 'migrate' && migrateOptions !== undefined) {
        try {
          const result = await library.runMigrations(client, {
            ...migrateOptions,
            log: (line) => log('info', line),
            signal: controller.signal,
          });
          state.applied = result.steps.map(stepJson);
          state.deferred = [...result.deferred];
          state.journal.upgraded = result.journalUpgraded;
          const changed = result.steps.length > 0 || result.journalUpgraded;
          if (state.signal !== null) {
            log(
              'warn',
              `${state.signal} came while the last step ran: nothing was left to stop, every step is applied (exit 0)`,
            );
          }
          if (!json) {
            io.stdout(
              `${scrub(
                [
                  result.steps.length > 0
                    ? `applied ${result.steps.length} step(s) in ${(result.durationMs / 1000).toFixed(1)} s:`
                    : `up to date: nothing to apply${result.journalUpgraded ? ' (the journal table was upgraded)' : ''}`,
                  ...result.steps.map(stepLine),
                  ...(result.deferred.length > 0
                    ? [`deferred until phase contract: ${result.deferred.join(', ')}`]
                    : []),
                ].join('\n'),
              )}\n`,
            );
          }
          return finish(EXIT_CODE.ok, changed ? 'applied' : 'up-to-date', changed, null);
        } catch (error) {
          await terminating;
          if (!(error instanceof library.MigrationRunError)) {
            throw error;
          }
          const verdict = runErrorVerdict(error, state.signal);
          state.applied = error.applied.map(stepJson);
          state.journal.upgraded = error.journalUpgraded;
          state.failedStep =
            error.failedStep === null
              ? null
              : {
                  tags: [...error.failedStep.tags],
                  kind: error.failedStep.kind,
                  failedTag: error.failedStep.failedTag,
                  leftInvalidIndexes: error.leftInvalidIndexes.map((index) => ({ ...index })),
                };
          const message = debug ? errorText(error, true) : error.message;
          log('error', `${verdict.heading}: ${message}`);
          if (error.applied.length > 0 && verdict.exitCode !== EXIT_CODE.ok) {
            log(
              'error',
              `applied by this run before it stopped: ${error.applied.flatMap((step) => step.tags).join(', ')}`,
            );
          }
          return finish(
            verdict.exitCode,
            verdict.outcome,
            verdict.changed,
            reportError(verdict.outcome, error.reason, message, error),
          );
        }
      }
      const interrupted = async (): Promise<number> => {
        await terminating;
        log('error', `INTERRUPTED by ${state.signal ?? 'a signal'}: the ${command} did not finish (exit 8)`);
        return finish(
          EXIT_CODE.interrupted,
          'interrupted',
          false,
          reportError('interrupted', null, `interrupted by ${state.signal ?? 'a signal'}`, undefined),
        );
      };
      try {
        if (command === 'plan') {
          const plan = await library.planMigrations(client, {
            migrationsFolder: folder,
            ...journal,
            ...(values['transaction-per-migration'] === true ? { transactionPerMigration: true } : {}),
            ...(phase === undefined ? {} : { phase: phase as MigrationPhase }),
          });
          if (state.signal !== null) {
            return await interrupted();
          }
          const pending =
            plan.steps.reduce((sum, step) => sum + step.migrations.length, 0) + plan.deferred.length;
          state.plan = plan;
          state.pending = pending;
          if (!json) {
            io.stdout(`${scrub(library.formatMigrationPlan(plan).join('\n'))}\n`);
          }
          if (values['fail-if-pending'] === true && pending > 0) {
            return finish(EXIT_CODE.findings, 'pending', false, null);
          }
          if (values['fail-if-edited'] === true && plan.edited.length > 0) {
            return finish(EXIT_CODE.findings, 'edited', false, null);
          }
          return finish(EXIT_CODE.ok, 'planned', false, null);
        }
        const drift = await library.detectSchemaDrift(client, {
          migrationsFolder: folder,
          ...journal,
          ...(values.schema === undefined ? {} : { schema: values.schema }),
          ...(values['ignore-table'] === undefined ? {} : { ignoreTables: values['ignore-table'] }),
        });
        if (state.signal !== null) {
          return await interrupted();
        }
        state.drift = drift;
        if (!json) {
          io.stdout(
            `${scrub(
              drift.length === 0
                ? 'no drift'
                : drift
                    .map(
                      (item) =>
                        `${item.kind} ${item.object}` +
                        (item.expected === undefined && item.actual === undefined
                          ? ''
                          : ` (expected: ${item.expected ?? '-'}, actual: ${item.actual ?? '-'})`),
                    )
                    .join('\n'),
            )}\n`,
          );
        }
        return drift.length === 0
          ? finish(EXIT_CODE.ok, 'no-drift', false, null)
          : finish(EXIT_CODE.findings, 'drift', false, null);
      } catch (error) {
        if (state.signal !== null) {
          return await interrupted();
        }
        if (!(error instanceof library.MigrationRunError)) {
          throw error;
        }
        const message = debug ? errorText(error, true) : error.message;
        if (error.reason === REFUSAL_REASON.options) {
          return usage(message);
        }
        if (error.reason === REFUSAL_REASON.snapshot || error.reason === REFUSAL_REASON.nothingApplied) {
          log('error', `COULD NOT DETERMINE (exit 11): ${message}`);
          return finish(
            EXIT_CODE.undetermined,
            'undetermined',
            false,
            reportError('undetermined', error.reason, message, error),
          );
        }
        log('error', `REFUSED (exit 5): ${message}`);
        return finish(
          EXIT_CODE.refused,
          'refused',
          false,
          reportError('refused', error.reason, message, error),
        );
      }
    } finally {
      offSignal();
      offWarning();
      await terminating;
      if (client !== undefined) {
        await closeClient(client);
      }
    }
  } catch (error) {
    if (error instanceof CliUsageError) {
      return usage(error.message);
    }
    const message = errorText(error, debug);
    log('error', `INTERNAL ERROR (exit 1): ${message}`);
    return finish(
      EXIT_CODE.internal,
      'internal-error',
      null,
      reportError('internal-error', null, message, error),
    );
  }
}

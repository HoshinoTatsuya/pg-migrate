import { MIGRATE_DEFAULTS } from '../constants/migrate-defaults.constant';

/**
 * `pg-migrate --help` and `pg-migrate <command> --help`. Defaults come from `MIGRATE_DEFAULTS`, never typed
 * in: the help cannot drift from the library. The README quotes these texts and a spec compares them.
 */
export function pgMigrateHelp(command: string | undefined): string {
  const connection = [
    'Connection (never on the command line):',
    '  --url-env NAME             env var with the connection URL (default: DATABASE_URL);',
    '                             a URL without password plus PGPASSWORD also works',
    '  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead',
    '  --connect-timeout-ms N     keep retrying until N ms (default: 60000)',
  ];
  const common = [
    'Common:',
    '  --folder DIR               the drizzle-kit output folder (required)',
    `  --migrations-schema NAME   journal schema (default: ${MIGRATE_DEFAULTS.JOURNAL_SCHEMA})`,
    `  --migrations-table NAME    journal table (default: ${MIGRATE_DEFAULTS.JOURNAL_TABLE})`,
    '  --project-dir DIR          where drizzle-orm is resolved from (default: current directory)',
    '  --format text|json         result on stdout (default: text); --json is short for --format json',
    '  --json-file PATH           also write the JSON report to PATH',
    '  --log-format text|json     progress lines on stderr (default: text)',
    '  --debug                    stack traces in error output (secrets still removed)',
  ];
  if (command === 'migrate') {
    return [
      'Usage: pg-migrate migrate --folder DIR --lock-key KEY [options]',
      '',
      'Applies pending migrations under the advisory lock.',
      '',
      '  --lock-key KEY                       advisory lock key, one per application sharing the',
      '                                       database (required; use the key of your current',
      '                                       deploy script when switching to the CLI)',
      '  --lock-key-hash hashtext|int8        (default: hashtext)',
      `  --lock-wait-ms N                     ceiling on waiting for the lock (default: ${MIGRATE_DEFAULTS.LOCK_WAIT_MS})`,
      `  --lock-poll-ms N                     (default: ${MIGRATE_DEFAULTS.LOCK_POLL_MS})`,
      `  --lock-timeout-ms N                  lock_timeout of migration statements (default: ${MIGRATE_DEFAULTS.LOCK_TIMEOUT_MS})`,
      `  --no-transaction-lock-timeout-ms N   lock_timeout of no-transaction steps (default: ${MIGRATE_DEFAULTS.NO_TRANSACTION_LOCK_TIMEOUT_MS})`,
      '  --lock-timeout-attempts N            attempts of a step refused by lock_timeout (55P03),',
      '                                       the first included (default: 1 = no retry)',
      '  --lock-timeout-backoff-ms N          first pause between attempts, doubled each time,',
      '                                       with jitter (default: 0)',
      '  --statement-timeout-ms N             statement_timeout for the run (default: not set)',
      '  --idle-in-transaction-timeout-ms N   (default: not set)',
      `  --schema NAME                        schema checked for INVALID indexes (default: ${MIGRATE_DEFAULTS.SCHEMA})`,
      '  --invalid-index-schema NAME          one more schema to check (repeatable)',
      '  --ignore-invalid-index SCHEMA.INDEX  an INVALID index that does not refuse (repeatable)',
      '  --cleanup-invalid-indexes            drop INVALID indexes a failed no-transaction step left',
      '  --transaction-per-migration          one transaction per migration',
      '  --phase expand|contract              expand/contract phases (default: phases ignored)',
      '  --allow-out-of-order                 drizzle-orm 1.x: apply a migration older than the last',
      '                                       applied one instead of refusing',
      `  --slow-migration-ms N                warn about steps slower than N ms (default: ${MIGRATE_DEFAULTS.SLOW_MIGRATION_MS})`,
      '',
      ...connection,
      '',
      ...common,
      '',
    ].join('\n');
  }
  if (command === 'plan') {
    return [
      'Usage: pg-migrate plan --folder DIR [options]',
      '',
      'Shows what migrate would run and the lock each statement takes. Read-only: no lock, no change.',
      '',
      '  --transaction-per-migration          the steps as migrate would cut them with this flag',
      '  --phase expand|contract              the steps of this phase',
      '  --fail-if-pending                    exit 10 when a migration is pending',
      '  --fail-if-edited                     exit 10 when an applied migration was edited since',
      "                                       (or the folder is another application's)",
      '',
      ...connection,
      '',
      ...common,
      '',
    ].join('\n');
  }
  if (command === 'drift') {
    return [
      'Usage: pg-migrate drift --folder DIR [options]',
      '',
      'Compares the database with the drizzle-kit snapshot of the last applied migration. Read-only.',
      '',
      `  --schema NAME                        schema of snapshot tables without one (default: ${MIGRATE_DEFAULTS.SCHEMA})`,
      '  --ignore-table SCHEMA.TABLE          a table legitimately absent from the snapshot (repeatable)',
      '',
      ...connection,
      '',
      ...common,
      '',
    ].join('\n');
  }
  return [
    'Usage: pg-migrate <command> [options]',
    '',
    "Runs a drizzle-kit migrations folder with drizzle's own migrator, under an advisory lock",
    'and lock_timeout, refusing INVALID indexes and skipped or out-of-order migrations before',
    'any change.',
    '',
    'Commands:',
    '  migrate   apply pending migrations',
    '  plan      show what migrate would run and the lock each statement takes (read-only)',
    '  drift     compare the database with the drizzle-kit snapshots of the applied migrations',
    '',
    ...connection,
    '',
    ...common,
    "  -h, --help                 this text; `pg-migrate <command> --help` for the command's options",
    '  -v, --version              versions of pg-migrate, drizzle-orm (and where from), Node.js',
    '',
    'Exit codes:',
    '  0 done   2 usage   3 cannot connect   4 lock wait exceeded   5 refused before any change',
    '  6 failed during a migration (state reported)   7 outcome unknown (run `plan` before retrying)',
    '  8 interrupted (state reported)   10 drift found / pending or edited (plan --fail-if-…)',
    '  11 drift could not be determined   1 internal error',
    '',
  ].join('\n');
}

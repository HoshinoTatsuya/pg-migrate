# Changelog

All notable changes to `@hoshinotatsuya/pg-migrate` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses
[Semantic Versioning](https://semver.org/) with the pre-1.0 convention: a **minor** bump may break the API,
a **patch** bump never does. Every breaking release has a "Migration" subsection.

## [0.13.2] - 2026-12-23

### Fixed

- **The INVALID-index refusal advised `REINDEX` where it locks every later deploy out.** When the index was left by a
  migration that is not recorded as applied and creates it without `IF NOT EXISTS` (what drizzle-kit writes), `REINDEX`
  makes the index valid, and the migration then fails with "already exists" (42P07) on every run. The refusal now names
  the migration and prints `DROP INDEX`, after which the migration builds the index again, along with the indexes the same
  file built before the failure. `REINDEX` stays the advice for a file with `IF NOT EXISTS`, for a file whose earlier
  statement needs the index (`DROP INDEX`, `ALTER INDEX … RENAME`), and for an applied migration.
- **CLI: a reader that closed the pipe (`pg-migrate migrate … 2>&1 | head -1`) crashed the run in the middle** with exit 1
  ("write EPIPE"). The run now goes on and the exit code is its own.
- CLI: a password that is not given at all, a user without the `CONNECT` privilege (42501), more TLS errors, an unreadable
  certificate file and a setting the server rejects at connect (`options=-c …`) are named in a hint and end the run at once.
  They were retried until `--connect-timeout-ms`, or reported without a cause.
- CLI: the report and the "connected to" line name the host, port, database and user the driver connected with. With
  `?host=` or `?port=` in the URL they named the host of the URL instead.
- CLI: a URL whose host is only in the query (`postgres://app@/db?host=/cloudsql/…`) is accepted, as node-postgres does.
- The refusals of a skipped and of an out-of-order migration say that a new timestamp or folder name makes a database that
  already has the migration run it again.
- README: snapshot version 10 is written by drizzle-kit 1.0.0-rc.6 only; `lockTimeoutMs` should stay above
  `deadlock_timeout`, or an autovacuum that holds the table is never cancelled.

## [0.13.1] - 2026-12-22

Documentation only; the code is the same as in 0.13.0.

### Fixed

- README: the install command listed `drizzle-orm` and `pg`. `npm i -D` moves packages it is given from `dependencies`
  to `devDependencies`, so an image built with `--omit=dev` was left without them. If you ran it, check your
  `package.json`. The command now names only pg-migrate.
- README, "a few lines around `migrate()`": it advised a blocking `pg_advisory_lock`. A session waiting in it holds a
  snapshot, and a `CREATE INDEX CONCURRENTLY` run under the same lock deadlocks with it (40P01, reproduced on Postgres
  17.11) and leaves an INVALID index. The advice is now to poll `pg_try_advisory_lock`, as pg-migrate itself does, and to
  use `SET LOCAL lock_timeout`, since a plain `SET` stays on a pooled connection.
- README: `atlas migrate lint` is part of the paid Atlas Pro; RDS Proxy is described from the AWS documentation, not
  from a test.

## [0.13.0] - 2026-12-22

Compatibility with the migrations table and the no-transaction migrations of drizzle-orm 1.0.0-rc.7. Upgrade
pg-migrate **before** drizzle-orm: see the first entry under "Fixed". rc.7 is not on npm yet, so this is tested
against its source (the `rc7` branch, read 2026-12-22), not against the package.

### Fixed

- A migration that drizzle-orm rc.7 left halfway (its row has `applied_statements`) was read as applied: the run
  reported "nothing to apply" and the remaining statements were silently skipped. It is now pending and continued after
  the applied statements. Refused before any change, with the new reason `partially-applied`: an applied statement
  that was edited since, or a file that no longer starts with `-- drizzle:no-transaction`. An `applied_statements`
  value that is not a list of hashes is a refusal too (`journal-rows`).
- With drizzle-orm rc.7, which applies every migration in its own transaction, a failed step would have kept its
  earlier migrations while the error said "all of them rolled back". The step is now one transaction on every version.
- A step with a file that ends the transaction itself (`COMMIT`) is applied as drizzle applies it, and its failure no
  longer claims "all of them rolled back": what the file committed stays, and the error says so.
- An order check that ignored halfway rows would have let an older migration run before the rest of the halfway one.
- On drizzle-orm 0.45, after a rollback from 1.0.0-rc.7 or later, a halfway row is a refusal (`partially-applied`): 0.45
  takes it as applied.
- INVALID indexes left by a failure: for the index of a partitioned table the message prints `DROP INDEX` without
  `CONCURRENTLY`, which Postgres does not accept there.

### Added

- `-- drizzle:no-transaction` as the first line of a migration runs it outside a transaction, as
  `-- pg-migrate:no-transaction` does; before, `CREATE INDEX CONCURRENTLY` in such a file failed with 25001. On
  drizzle-orm 1.x, when the table has drizzle's `applied_statements` column, every finished statement is recorded in
  drizzle's own format, so drizzle can continue what pg-migrate started and the other way round.
- `MigrationPlan`: `appliedStatements` of a migration that stopped halfway; `statements` lists the ones left.
- The INVALID-index refusal prints `DROP INDEX` instead of `REINDEX` for an index that the next statement of a halfway
  migration builds: after a rebuild that statement would fail with "already exists" on every run.
- `MigrationStepError.continues`: the step recorded its statements, and a repeat continues after them;
  `recordSql`: the last statement was applied and could not be recorded, with the command that records it;
  `endsTransaction`: a file of the step has its own `COMMIT`.
- The INVALID index of a partitioned table (`CREATE INDEX … ON ONLY`) created by a migration that stopped halfway is a log
  line, not a refusal: the statements that are left attach the partitions.

### Changed

- `-- drizzle:no-transaction` below a `-- pg-migrate:` line is a refusal: drizzle ignores it there.

### Known limitation

- `drift` reads drizzle-kit snapshots of version 10. drizzle-kit rc.7 converts the folder to format 11 (`drizzle-kit up`),
  and `drift` refuses it until that format is supported. `migrate` and `plan` do not read snapshots.

### Migration

Nothing to change in code. A `switch` over `REFUSAL_REASON` gets one more value, `partially-applied`.
- A migration that uses an enum value added by an earlier one pending in the same run fails with "unsafe use of new
  value", as with drizzle up to 1.0.0-rc.6; rc.7 applies it. Set `transactionPerMigration: true` for that run.

## [0.12.2] - 2026-12-14

### Documentation

- `SECURITY.md`: how to report a vulnerability privately (a GitHub private security advisory), what to
  expect and which versions get fixes; both READMEs link it.

## [0.12.1] - 2026-12-13

### Documentation
- README: the CLI replaces every occurrence of a secret, including inside words of its own messages, so a very short password garbles the text where it matches (safety over readability). No code change.

## [0.12.0] - 2026-12-08

### Added

- A command-line tool, `pg-migrate` (the package's `bin`): `pg-migrate migrate`, `plan` (`--fail-if-pending`: exit 10
  when a migration is pending) and `drift` over a drizzle-kit folder, with the library's options as flags
  (`--lock-key`, `--lock-wait-ms`, `--lock-timeout-ms`, `--lock-timeout-attempts`, `--phase`, `--allow-out-of-order`,
  …; the defaults in `--help` come from `MIGRATE_DEFAULTS`). `npx --no-install pg-migrate migrate --folder ./drizzle
  --lock-key myapp:schema-migrations` replaces the deploy script.
  - One exit code per outcome (`EXIT_CODE`, exported): 0 done, 1 internal error, 2 usage, 3 cannot connect, 4 lock
    wait exceeded, 5 refused before any change, 6 failed with the applied steps reported, 7 outcome unknown (the
    connection was lost during a step), 8 interrupted by a signal, 10 findings (drift, pending), 11 drift could not be
    determined. 1 is never "findings": Node.js exits with 1 on a crash.
  - `--format json` / `--json-file PATH`: a report with `schemaVersion: 1` (outcome, exit code, `changed`, the
    connection without the URL, the drizzle-orm used, applied steps, the failed step with the INVALID indexes it left,
    the signal, the error with SQLSTATE, detail and hint), printed on every path including usage errors and written
    atomically. Its JSON Schema ships in the package: `@hoshinotatsuya/pg-migrate/schema/report.v1.json`.
  - The connection comes from the environment only (`DATABASE_URL`, `--url-env NAME`, or `--pg-env` for the libpq
    variables). A connection string on the command line is refused unseen; an unset or empty variable, a value that is
    not a `postgres://` URL (node-postgres would read most of the password as the database name) or does not parse
    is exit 2. All output passes one scrubber (the URL, the password raw, encoded and decoded, `password=` values,
    `PGPASSWORD`); errors are printed by their fields, stack traces only with `--debug`. A wrong password, a missing
    database and a TLS failure are not retried. node-postgres's multi-line `sslmode` warning becomes one line.
  - The drizzle-orm check: the CLI compares the project's drizzle-orm (`--project-dir`) with the one pg-migrate
    loads and refuses a mismatch (exit 2, both versions and paths) before loading the library.
  - Signals: the first SIGINT/SIGTERM stops the lock wait at once or lets the running step finish and starts no other
    (exit 8; during the last step: exit 0, the signal reported); a second one terminates the session from a second
    connection and closes it (exit 7). `plan` and `drift` stop at the first (exit 8).
  - `examples/ci/`: a GitHub Actions deploy step and a pull-request check (migrate, drift, plan), quoted in the
    READMEs and checked against the CLI's flags.
- `MigrationRunError`: every failure of `runMigrations` (and the refusals of `planMigrations` and
  `detectSchemaDrift`) has `outcome` (`MIGRATION_OUTCOME`: `refused`, `lock-wait-exceeded`, `failed`, `unknown`,
  `interrupted`, `connection-lost`), decided by the stage of the run, not by the text; `reason` (`REFUSAL_REASON`) of a
  refusal, named where it is thrown; `applied` (the steps this run finished before the failure: before, they were
  lost on the failure path); `journalUpgraded`; `failedStep`; `leftInvalidIndexes`; `lostConnection`. The message is
  unchanged.
- `MigrationReport.journalUpgraded`: a drizzle-orm 0.45 migrations table upgraded in place is a change even when no
  migration was pending.
- `connectWithRetry(…, { retryable })`: a failure the predicate calls permanent stops at once.
- `plan --fail-if-edited` (exit 10) and `MigrationPlan.edited`: the migrations the journal counts as applied whose
  file text changed since, or a folder of another application with the same timestamps. drizzle does not repeat
  them and nothing is pending for them, so `plan` answered "nothing to apply" and a CI check could not fail on it;
  `runMigrations` still only logs them. One rule decides both (`editedMigrations`).
- `FailedStep.failedTag` (`MigrationRunError.failedStep`, the report's `failedStep`): which migration of the step
  failed. In one transaction for several migrations (the default) `tags` lists all of them and did not say which
  one failed; drizzle's `DrizzleQueryError.query` names the statement, and the statement belongs to one migration.
- `scripts/check-cli-kit-copy.sh` and a CI job: the files of `src/cli-kit/shared-files.txt` (the secret forms and
  the scrubber, the connection-string checks, the atomic report file) must be identical to the other CLI package's
  copy. The two copies had drifted, and each leak below was closed in one copy only.

### Changed

- `runMigrations` throws `MigrationRunError` for every failure. Its `cause` is the original failure: the
  `MigrationStepError` of a failed step (as before), and now also the signal's reason, a hook's error or a driver
  error, which were thrown as they were.
- `connectWithRetry` keeps the last driver error as the `cause` of its deadline error (before: only in the text).
- A migrations folder that cannot be read (drizzle's own reader, the journal JSON) and an unreadable drizzle-kit 0.x
  snapshot are refusals with a reason (`folder`, `snapshot`); the messages are unchanged.

### Fixed

Found by an adversarial review of the CLI before release; each has a spec that spawns the built CLI.

- `--log-format json` printed the password when the server repeated it (a database named like the password) and it
  contained `"` or `\`: the line was scrubbed after `JSON.stringify`, which escapes those characters. Messages are
  now scrubbed before they are serialised, and the scrubber also knows the JSON-escaped forms.
- The scrubber did not know the half-decoded form node-postgres gives a database name read from the URL path
  (`decodeURI`: reserved characters stay encoded), which the server repeats in "database … does not exist"; the
  password leaked in text and JSON alike when it had reserved characters.
- A second SIGINT/SIGTERM only closed the socket. The server notices that on its next write, so a long statement ran
  to its end after the CLI exited, holding its locks and the migration lock, and a rerun got exit 4. The session is
  now terminated from a second connection first (`pg_terminate_backend` with a 5 s wait): the transaction is rolled
  back and the lock freed before the CLI exits; if that connection fails, stderr says the statement may still run.
- A signal during `plan` or `drift` was ignored (exit 0 after the work); they only read and now stop at once (exit
  8). A signal during the last step of `migrate` is exit 0 with `signal` in the report (nothing is left to stop):
  documented, the README promised exit 8.
- `--json-file` naming an existing directory was accepted and the report silently not written at the end (exit 0).
  It is exit 2 before connecting; a rename that still fails at the end is an error line on stderr. The temporary
  file is opened with `wx` and a random name (it followed a planted symlink).
- A URL whose password has an unencoded `/`, `?` or `#` before an `@` (`postgres://app:5544/xy@db/app`) parses as
  host `app`, port `5544`: it is exit 2 now, like an unparsable URL. A `user:password@host` argument without a scheme
  is refused as a connection string on the command line.
- A drizzle-kit 0.x journal with no entries was "up to date" (exit 0); it is refused like an empty folder (exit 5,
  reason `folder`), for `migrate`, `plan` and `drift`.
- A failure after applied steps began with "Migrations not applied:"; it now begins with "Migration failed; applied
  by this run before it and kept: …".
- The README's POSIX idiom `if ! npx …; then code=$?; fi` always gave 0 (`$?` of the `!`): it is `|| code=$?`, run by
  a spec under `set -e`. The README also says that `--help` and `--version` print text with `--json`, that drift
  shares the codes 1, 2, 3, 5 and 8, and what a second signal does.
- The README and `examples/deploy-options.ts` caught `MigrationStepError` on the error `runMigrations` throws. That
  branch never ran: a step failure was always wrapped in a plain `Error` with the step error as its `cause`. The
  example now catches `MigrationRunError` and reads `outcome`, `failedStep` and `applied`.

### Migration

- Code that compared the thrown value with the signal's reason, a hook's error or a `RESET` failure by identity
  (`error === reason`) compares `error.cause` instead; `error.message` and `error instanceof Error` are unchanged.
- Code that matched refusal texts can use `error.outcome` and `error.reason`.

## [0.11.2] - 2026-12-08

### Fixed

- The 55P03 hint of `migrationFailure` (a migration waited for a lock longer than `lock_timeout`) gave a query over
  `pg_stat_activity` that listed the open transactions of every database of the cluster and the operator's own
  session. A lock on a relation belongs to its database, so the transactions of other databases cannot hold it, and
  the query's own implicit transaction always made the operator's session a candidate: on a shared cluster the list
  pointed at sessions that had nothing to do with the wait. The query now has `datname = current_database()` and
  `pid <> pg_backend_pid()`, and the hint says to run it in the migrated database. Checked against a server: a holder
  in the migrated database is listed, an open transaction in another database and the session running the query
  are not.

## [0.11.1] - 2026-12-08

No changes to the package's code: the reproductions, the support statement and CI.

### Fixed

- `repro/compose.yml` mounted its tmpfs on `/var/lib/postgresql/data`. The official Postgres images from 18 on refuse
  to start with a mount there ("unused mount/volume"), so `repro/run.sh` could not run on them. The tmpfs is now on
  `/var/lib/postgresql` with `PGDATA=/var/lib/postgresql/tmpfs-data` inside it: on the images up to 17 a tmpfs on
  `/var/lib/postgresql` alone is not enough, since they declare `/var/lib/postgresql/data` a volume and Docker puts
  an anonymous volume (on disk) over it. Checked on 17.11 and 19.0; with the old mount the 19.0 run fails at start.

### Changed

- `repro/compose.yml`: `REPRO_PG_IMAGE` replaces the Postgres image (the default stays 17.11 pinned by digest); the
  first line of the output already names the server version the run got. Documented in `repro/README.md`. All five
  scripts behaved as documented on 17.11 and on 19.0.
- Postgres 19 is supported and tested: the full suite (both drizzle lines) and the reproductions passed on
  PostgreSQL 19.0 (`postgres:19-alpine`). The README (English and Russian) lists 15, 16, 17, 18, 19; Postgres below 15
  is still not tested.
- CI: `19` in the Postgres matrix of the `test` job; the `repro` job runs the reproductions a second time on
  `postgres:19-alpine`.

## [0.11.0] - 2026-12-08

### Changed

- A step outside a transaction is recorded only if every `CREATE INDEX … IF NOT EXISTS` that Postgres skipped
  (NOTICE 42P07, the name was taken) found a valid index of the same table with the definition the statement
  describes. `IF NOT EXISTS` compares names only: a valid non-unique index with the name of a unique one, an index on
  another column or with another predicate, or a relation that is not an index at all was recorded as the index the
  migration builds, and an INVALID one outside the checked schemas was not seen. The definitions are compared as
  `pg_get_indexdef` prints them; the statement's own is built on an empty temporary copy of the table
  (`CREATE TEMP TABLE … (LIKE …)`) in a transaction that is rolled back, so the check needs the `TEMP` privilege. A
  skip that cannot be compared (a statement that cannot be built that way, or one the check cannot read, such as a
  comment inside `CREATE … INDEX … ON table`) is refused, not passed. An index built by hand with the same definition
  passes, as before.
- The INVALID-index check also covers every schema the folder's migrations create (`CREATE SCHEMA`, what
  drizzle-kit writes for a `pgSchema`) or rename to, on top of `schema`, `migrationsSchema` and
  `invalidIndexSchemas`. A deploy may now refuse on an INVALID index there that it did not see before.
- The refusal on an INVALID index explains 42P10 and the duplicates for a unique index only; for a non-unique one it
  says that no query uses the index. It ends with what the refusal costs: every deploy stops there until the index
  is rebuilt or listed in `ignoreInvalidIndexes`.
- An INVALID index found only by the check after the run is refused with a message that says the migrations of the
  run are applied and recorded (the usual "rebuild before the deploy" read as if nothing had been applied).
- The refusal on a migration drizzle-orm 0.45 would skip no longer says "forever": it says drizzle-orm 0.45 would
  skip it on every deploy, and the first deploy after an upgrade to drizzle-orm 1.x would apply it out of order.
- A batched step that hits `max=N` says how many rows that cap covers: the last, empty run counts too, so
  `max=N` covers at most (N − 1) × batch rows.
- `InvalidIndex` has a new field, `unique`.

### Documentation

- README: the `IF NOT EXISTS` check, the schemas the INVALID-index check covers and what a refusal costs (every
  deploy, hotfixes included); the `max=N` boundary; the application can keep any driver, only the deploy step needs
  `pg` and a direct connection (Neon without `-pooler`, Supabase's session mode on port 5432); strong_migrations and
  safe-pg-migrations as prior art; the package's age and versioning in the limits.

### Reproductions

- `repro/5-drizzle-kit-migrate.mjs` runs scenarios 2 and 4 through `drizzle-kit migrate` (0.31.11 with
  drizzle-orm 0.45.4, 1.0.0-rc.6 with drizzle-orm 1.0.0-rc.6): the same outcomes as `migrate()`.
- PostgreSQL 17.11 pinned by tag and digest in `repro/compose.yml`; `repro/` and `repro/drizzle-1/` install from
  their own `package-lock.json` (`npm ci`), so the transitive dependencies are pinned too.
- Quoted refusal messages are marked as cut (`…`) where the script prints only their first part.

## [0.10.0] - 2026-12-07

### Changed

- The INVALID-index check no longer refuses an index that another session is building right now. A
  `CREATE INDEX CONCURRENTLY` (or `REINDEX CONCURRENTLY`) in progress is visible to every session with
  `indisvalid = false` from its first phase on, so a deploy refused while someone built an index by hand, with a
  `REINDEX` in the message. Such an index now gets a log line; if the build fails, the next run refuses it. It is also
  not counted as left behind by a failed step outside a transaction, and `cleanupInvalidIndexes` never drops it.
  Builds are read from `pg_stat_progress_create_index` of the current database; a role without `pg_read_all_stats`
  does not see another role's build, so such an index is still refused, and the refusal names the sessions whose
  builds the role cannot see.
- The index of a partitioned table created `ON ONLY` is INVALID by design until every partition has an index attached
  to it, and `REINDEX` does not change that. It is still refused (an upsert through the parent answers 42P10 as
  well), but the message lists the partitions without an attached index and gives `ALTER INDEX … ATTACH PARTITION`
  instead of `REINDEX`.
- `InvalidIndex` has three new fields: `partitioned`, `unattachedPartitions` and `builtByPid`.
- When the migration lock is held by another backend than this session's (a pooler in transaction mode), the refusal
  names both backends and how to release the lock (`pg_terminate_backend` from a direct connection): through such a
  pooler the unlock lands on some server connection too, and the lock would otherwise make the next deploy wait for
  `lockWaitMs`.

### Added

- `ignoreInvalidIndexes` option: INVALID indexes, as `schema.index`, that do not refuse the deploy (a partitioned
  index while its partitions are being attached, an index being fixed by hand); each gets a log line on every run.
  Entries that are not exactly `schema.index` are refused when the options are checked. `refuseInvalidIndexes` takes
  the same list as a fourth argument.
- `max=N` parameter of the `-- pg-migrate:batched` header: at most N runs of each statement, the final empty one
  included. "Until zero rows" never ends if the application keeps writing rows the statement selects; a statement
  that still changes rows on its N-th run now fails the step, with the finished batches kept. Without `max` there is
  no cap, as before.

### Documentation

- README: the pooler section says what the lock check can and cannot detect (one probe right after the lock; a
  transaction-mode pooler can pass it by chance, PgBouncer reuses server connections last-in, first-out), that RDS
  Proxy pins the session on `pg_try_advisory_lock` and `set_config` and works, and drops RDS Proxy from the list of
  transaction-mode poolers. `lock_timeout` is described as per lock acquisition; `transactionPerMigration` says that
  by default an `ACCESS EXCLUSIVE` is held until the whole batch of pending migrations commits.
- README, batched backfills: an index on the rows still to do (otherwise every batch walks past the rows already done),
  new rows that keep the backfill from ending, and `max=N`.
- README, "Why not X?": Atlas; pgroll keeps drizzle-kit as the generator (its ORM guide); drizzle-kit 1.0's
  commutativity check in `check` and `generate`; drizzle-kit 0.31's `check` exits 1 on a snapshot collision; two
  squawk rules that need a decision with pg-migrate (`require-lock-timeout`, `prefer-robust-stmts`); Flyway, Prisma
  Migrate, node-pg-migrate and Liquibase have a migration lock; PR #6451 was closed when its base branch was deleted,
  not by a review; a migration skipped by drizzle-orm 0.45 is applied out of order by the first deploy after an
  upgrade to 1.x.
- The query to look for INVALID indexes before switching marks indexes being built and partitioned ones.

### Reproductions

- `repro/1-invalid-index.mjs` retries the failed build with `IF NOT EXISTS` (it succeeds with a NOTICE and builds
  nothing), and scripts 1 to 3 run their BEFORE side against drizzle-orm 1.0.0-rc.6 as well as 0.45.4.
- `repro/4-out-of-order.mjs` upgrades a database where drizzle-orm 0.45.4 skipped a migration to drizzle-orm
  1.0.0-rc.6: the first 1.x deploy applies it, out of order; pg-migrate refuses it on that deploy too.

## [0.9.1] - 2026-12-07

### Fixed

- `formatMigrationPlan` printed the migration file header (`-- pg-migrate:no-transaction`,
  `-- pg-migrate:batched batch=5000 pause=20`) as the start of the statement text, and `— —:` for a statement that
  takes no blocking lock. A statement is now printed without the comment lines before it (the header is already
  shown as the step kind), and a new object that blocks nothing is `no blocking lock`. `MigrationPlan` itself is
  unchanged: `statement.text` still holds the statement as written, `lock.mode` is still `'—'` for such a statement.
- `planMigrations` listed a chunk of comments only (a header followed by `--> statement-breakpoint`) as a statement,
  "not classified". Such a chunk runs nothing and is no longer listed.
- `classifyStatementLock` called every `CREATE TABLE` "a new object: existing tables are not locked". Measured in
  `pg_locks` on Postgres 15.20 and 17.11 (now `src/statement-lock.db.spec.ts`), a new table that names an existing one
  locks it until the transaction ends: a foreign key takes SHARE ROW EXCLUSIVE on the referenced table (its writes
  stop), `PARTITION OF` ACCESS EXCLUSIVE on the parent, `INHERITS` SHARE UPDATE EXCLUSIVE on the parent; and
  `CREATE OR REPLACE VIEW` takes ACCESS EXCLUSIVE on the existing view (its readers wait). These are classified so
  now. Other new objects take at most ACCESS SHARE on the tables they name, and their note says so.

### Documentation

- README "Why not X?": the tools table follows the article's comparison. graphile-migrate runs `migrate` under
  `pg_try_advisory_lock` (a second run fails at once), refuses an edited committed migration by hash and has
  `--! no-transaction`; pgroll sets `lock_timeout` by default (500 ms), has batched backfills and `pgroll convert`;
  reshape and `drizzle-kit migrate` have rows (drizzle-kit 0.31.11's `drizzle-kit check` warns about journal
  timestamps that can cause a skip); squawk's `require-lock-timeout` is linked.
- README: the plan output for a table, a `no-transaction` index and a `batched` backfill, quoted from the spec run
  that holds it.

## [0.9.0] - 2026-12-07

### Added

- `detectSchemaDrift` on drizzle-kit 1.x folders (previously a refusal). drizzle-kit 1.x writes the whole schema
  only into the first migration's `snapshot.json`; every later one is a list of changes against its parents. The
  schema of the migrations applied in the database (by name, as drizzle-orm 1.x records them) is rebuilt from
  the base snapshot and the deltas in drizzle-kit's order: renames of tables, columns, enums and schemas move the
  columns, indexes and constraints that refer to them; a merge applies the other branch's changes; two branches
  applied before their merge migration both count. drizzle-kit is not needed at run time. The rebuild is checked
  entity by entity against drizzle-kit 1.0.0-rc.6's own reconstruction of a real folder
  (`test-fixtures/drizzle-kit-1/evolve`), and the result against the database drizzle's own `migrate()` builds
  from that folder, migration by migration.
- Refusals where the schema cannot be rebuilt, before any comparison: a snapshot version other than `10`
  (older ones: `drizzle-kit up`; newer ones are not supported yet), an entity type drizzle-kit 1.0 does not have,
  a delta naming an entity that does not exist, a parent missing from the folder, no base snapshot or two, a
  copied snapshot id, a migration applied while its parent is not.

### Fixed

- `detectSchemaDrift` reported a generated column (`GENERATED ALWAYS AS (…) STORED`) as `column-default`
  drift on drizzle-kit 0.x folders: Postgres keeps the generation expression where a DEFAULT would be, so the
  catalog shows the column as having one. A generated column now counts as having a DEFAULT on both lines.

## [0.8.0] - 2026-11-29

### Added

- **drizzle-orm 1.x support** (tested against 1.0.0-rc.6) next to 0.45: the peer range is
  `drizzle-orm >=0.45.2 <0.46 || >=1.0.0-rc.6 <2`. The folder layout is detected (drizzle-kit 0.x
  `meta/_journal.json` + `NNNN_name.sql`, or drizzle-kit 1.x `<timestamp>_<name>/migration.sql`) and must match the
  installed drizzle-orm; a folder of the other line, a folder with both layouts or with neither, and a 1.x folder
  name without the 14-digit timestamp are refusals before any query. Hashes, timestamps and the transactional steps
  are drizzle's own on both lines; on 1.x the database object is built with `drizzle({ client })`, because 1.x
  reads a positional client as a config and creates a pool of its own.
- drizzle-orm 1.x migrations table (`id, hash, created_at, name, applied_at`): steps outside a transaction record
  `name` like drizzle; a 0.45 table is upgraded in place under the advisory lock, with drizzle's own matching
  rules, before `beforeMigrate`. A row no folder migration explains, and a row without a name whose hash is a
  migration not applied by name, are refusals with nothing changed.
- `allowOutOfOrder` (drizzle-orm 1.x): drizzle 1.x applies a migration merged after a newer one out of order,
  silently; pg-migrate refuses it by default, naming it, and applies it with a log line when allowed.
  `refuseSkippedMigrations` takes `{ allowOutOfOrder }` and checks the line of the folder.
- `MigrationPlan.outOfOrder`: the pending migrations a 1.x run would refuse as out of order (empty on 0.45);
  `formatMigrationPlan` prints them.
- Tests and type checks against both lines: `pnpm test` runs the whole suite twice (`test:drizzle-0.45`,
  `test:drizzle-1` with drizzle-orm 1.x from the `test-deps/drizzle-1` workspace package), and `pnpm typecheck`
  compiles the sources against both (`tsconfig.drizzle-1.json`). The 1.x run also applies a real drizzle-kit
  1.0.0-rc.6 folder and checks it against drizzle's own `migrate()` in both directions and against drizzle's own
  table upgrade.

### Changed

- README: a first screen (the problem, install, a short example, "Why not X?" against drizzle `migrate()` 0.45 and
  1.0, squawk, pgroll and graphile-migrate, what the package does), then the reference, which is kept; a
  requirements table for both drizzle lines.
- On drizzle-orm 1.x the step split no longer refuses timestamps that do not increase in folder order: 1.x applies
  a step by name. On 0.45 it is still a refusal.
- The lines of the order check (edited migrations, out-of-order ones) are printed once per run, not again by the
  check after `beforeMigrate`.
- **Breaking for anyone matching message text:** all messages, log lines, error texts, comments and test names
  are now English (previously Russian). Error classes, codes and fields are unchanged; match on them, not on the
  text. Migration directives (`-- pg-migrate:...`) were already English and are unchanged.

### Not supported yet

- `detectSchemaDrift` on a drizzle-kit 1.x folder is a refusal: after the first migration, a 1.x `snapshot.json`
  holds only the changes against its parent, not the schema.

### Migration

- Code that matched the Russian message or log text must match the English text (for example
  `Migrations not applied`) or, better, the error class and fields.

## [0.7.2] - 2026-11-21

### Changed

- First public release as `@hoshinotatsuya/pg-migrate`, MIT; documentation in English (`README.md`) and Russian
  (`README.ru.md`), this changelog; no functional changes.
- README code samples live in `examples/*.ts`: they are type-checked against the real API by `pnpm typecheck`,
  the README is checked to quote them verbatim, and the quick start and the per-tenant example run against a real
  Postgres in the test suite.
- Dev dependencies: `@hoshinotatsuya/arch-gates` 0.12.2, `@hoshinotatsuya/jest-groups` 0.7.2.
- CI moved to GitHub Actions (`ci.yml`: typecheck, lint, tests on Postgres 15–18, build; `release.yml`: npm
  trusted publishing on a `vX.Y.Z` tag).

## [0.7.1] - 2026-11-21

### Fixed

- Migrator failure texts are built without a bare `String()`: a failure without a prototype or with a throwing
  `toString` no longer hides the original cause behind a `TypeError`.

## [0.7.0] - 2026-11-17

Second external audit: every claim was re-checked by an executable probe; true claims fixed, false ones pinned by
tests.

### Fixed

- `detectSchemaDrift`: no false `column-type` for `numeric(p, s)`, array synonyms, precision of zoned types and
  `char` without length; **constraints are compared** (`missing-constraint`/`extra-constraint`: primary key by
  columns, UNIQUE, foreign keys and CHECK by name); an INVALID index with the expected name is `index-invalid`;
  `schema` option for snapshots without a schema; the snapshot is that of the last **applied** migration of the
  folder; names longer than 63 bytes are compared truncated, as Postgres stores them. **(breaking)** — three new
  `SchemaDrift.kind` values.
- `runMigrationsForSchemas`: two migrators creating the same new schema no longer fail (23505 on
  `pg_namespace`); cancellation with `continueOnError` stops the walk.
- Batched migrations: `$1` inside a comment or string is not a parameter.
- Every failure of a non-transactional or batched step is a `MigrationStepError` with tags and kind; a failing
  `DROP INDEX CONCURRENTLY` under `cleanupInvalidIndexes` no longer replaces the step's failure.
- `beforeMigrate` leaving a transaction open or aborted is refused before migrations. **(breaking)**
- The lock holder is looked up in the current database only; the 55P03 hint of a non-transactional step names its
  own ceiling; a new migration with the same `when` as an applied one is refused as skipped.
- Stricter migration header **(breaking)**: `no-transaction` with `batched` is refused; parameter values are
  decimal digits only; `pause` above 2³¹−1 ms is refused.
- Compound `ALTER TABLE t a, b` is classified per action (strongest lock wins); string contents no longer affect
  lock classification.
- `connectWithRetry`: cancellation also aborts the running attempt.

### Migration

Handle the new `SchemaDrift.kind` values; remove `no-transaction` + `batched` pairs and non-digit parameter values
from headers; `beforeMigrate` must finish its own transactions.

## [0.6.1] - 2026-11-15

### Fixed

- The line about a `_ccnew`/`_ccold` leftover index is printed once per run.

## [0.6.0] - 2026-11-15

### Fixed

- A `lock_timeout` retry no longer records an INVALID index as applied: INVALID indexes are checked before every
  journal write of a non-transactional step, before each retry and after applying; a step that left an INVALID
  index is not retried unless `cleanupInvalidIndexes` removes it.
- Own lock ceiling for non-transactional steps: `noTransactionLockTimeoutMs` (default 10 min).
- Honest 55P03 hints per step kind; an `'error'` listener on the migrator client (a server-side session break no
  longer crashes the deploy process).

### Added

- `transactionPerMigration`; refusal on unordered `when` values when migrations run in steps; skipped-migration
  check repeated after `beforeMigrate`; no temporary directory (works with a read-only root filesystem);
  `connectWithRetry` minimum attempt time.
- Batched backfills (`-- pg-migrate:batched [batch=1000] [pause=50]`), expand/contract phases
  (`-- pg-migrate:phase=contract` and the `phase` option), strict migration headers (`MIGRATION_DIRECTIVE`),
  `planMigrations` + `formatMigrationPlan` + `classifyStatementLock`, `detectSchemaDrift`,
  `runMigrationsForSchemas`, `MigrationReport` with step durations and `slowMigrationMs`.

### Migration

- `runMigrations` returns a report instead of `undefined`.
- Non-transactional steps wait for locks up to `noTransactionLockTimeoutMs` (10 min): give the deploy job a longer
  ceiling or lower the option.
- A file whose first line starts with `-- pg-migrate:` but is not a known directive is refused; unordered `when`
  values in a folder with a marked migration are refused before any change.

## [0.5.0] - 2026-11-15

### Changed

- `exports` map: files outside the declared entry points can no longer be imported; exported dictionaries are
  deep-frozen.

## [0.4.0] - 2026-11-15

### Added

- Non-transactional migrations for `CREATE INDEX CONCURRENTLY`: a file whose first line is
  `-- pg-migrate:no-transaction` (`NO_TRANSACTION_MARKER`) runs statement by statement in autocommit and is then
  recorded in the drizzle journal with the same hash and timestamp drizzle would write.
- Refusal when the migration lock is not held by this session (transaction-mode pooler).
- `lockTimeoutRetry: { attempts, backoffMs }`, `invalidIndexSchemas`.

## [0.3.2] - 2026-11-14

### Added

- `refuseSkippedMigrations`: refusal on a migration drizzle would silently skip (its `when` is older than the last
  applied one); an edited applied migration is a log line, not a refusal.

## [0.3.0] - 2026-11-14

### Fixed

- Session cleanup after a hook that left a transaction (25P02): the transaction is rolled back first, then
  `RESET` and unlock; every cleanup step is attempted.
- `lockPollMs`, `connectWithRetry` deadline and interval are validated.
- `schema` does not move the journal (documented; a log line when `schema` is set without `migrationsSchema`).

## [0.2.0] - 2026-11-14

### Added

- `signal`, attempt time bounded by the remaining deadline in `connectWithRetry`, 64-bit lock keys
  (`lockKeyHash: 'int8'`), journal schema and table, session ceilings `statementTimeoutMs` and
  `idleInTransactionTimeoutMs`, REINDEX/DROP hints with schema and quoting.

## [0.1.3] - 2026-11-14

### Fixed

- Waiting for the advisory lock has a ceiling (`lockWaitMs`, 15 min) and reports the holder every 30 s.
- Cleanup no longer replaces the original failure; `lockKey` with surrounding spaces is refused.

## [0.1.1] – [0.1.2] - 2026-11-10

### Added

- `runMigrations` under an advisory lock with `lock_timeout` after the lock, refusal on INVALID indexes before any
  change, Postgres message/detail/hint in the failure (`migrationFailure`), `connectWithRetry`.

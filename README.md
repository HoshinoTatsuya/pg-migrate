# @hoshinotatsuya/pg-migrate

[![npm](https://img.shields.io/npm/v/@hoshinotatsuya/pg-migrate.svg)](https://www.npmjs.com/package/@hoshinotatsuya/pg-migrate)
[![CI](https://github.com/HoshinoTatsuya/pg-migrate/actions/workflows/ci.yml/badge.svg)](https://github.com/HoshinoTatsuya/pg-migrate/actions/workflows/ci.yml)

[Russian version](README.ru.md) · [Changelog](CHANGELOG.md)

With drizzle-kit migrations applied on deploy, two replicas can migrate at the same time, a migration can wait
without limit behind someone's open transaction, and every later deploy reports success over an INVALID index left by
a failed `CREATE INDEX CONCURRENTLY` (a retry with `IF NOT EXISTS` succeeds without building it); pg-migrate runs the
same drizzle-kit folder under an advisory lock and `lock_timeout`, and refuses the INVALID index before changing
anything.

From the command line (CI, a Kubernetes job, a release phase), with the connection URL in `DATABASE_URL`:

```sh
npm i -D @hoshinotatsuya/pg-migrate
npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations
```

`drizzle-orm` and `pg` are peer dependencies: the ones your project already has are used. Do not list them in this
command: `npm i -D` moves them from `dependencies` to `devDependencies`, and an image built with `--omit=dev` is left
without them. If the migration itself runs in such an image, install pg-migrate without `-D`.

Exit codes say what happened (0 done, 3 cannot connect, 4 lock wait exceeded, 5 refused before any change,
6 failed with the applied steps reported, 7 outcome unknown, …), and `--json-file` writes a versioned JSON report
([Command line](#command-line)). Or from code:

<!-- example: examples/deploy-step.ts -->
```ts
import { connectWithRetry, runMigrations } from '@hoshinotatsuya/pg-migrate';

/** The deploy step that runs before the new version starts (Kubernetes job, init container, release phase). */
export async function deploy(databaseUrl: string): Promise<void> {
  const client = await connectWithRetry({ connectionString: databaseUrl }, 60_000, 2_000, console.log);
  try {
    await runMigrations(client, {
      lockKey: 'billing:schema-migrations', // a second replica waits here instead of migrating in parallel
      migrationsFolder: './drizzle', // the drizzle-kit output folder, 0.x or 1.x layout
      log: console.log,
    });
  } finally {
    await client.end();
  }
}
```

## Why not X?

pg-migrate is a runner for an existing drizzle-kit folder. It does not generate migrations and has no migration
format of its own; drizzle-kit stays the tool that writes them, and drizzle-orm's own migrator applies the transactional
steps.

| | drizzle `migrate()`, drizzle-orm 0.45 | drizzle `migrate()`, drizzle-orm 1.0 (rc) | pg-migrate |
|---|---|---|---|
| two migrators at once | no lock ([#874](https://github.com/drizzle-team/drizzle-orm/issues/874), open) | no lock in 1.0.0-rc.6 ([PR #6451](https://github.com/drizzle-team/drizzle-orm/pull/6451) was closed unreviewed when its base branch was deleted) | session advisory lock, wait ceiling, holder logged |
| a table locked by a long transaction | no `lock_timeout` is set: the wait is as long as the server's own setting allows | the same | `lock_timeout` set after the advisory lock is taken |
| a migration merged after a newer one | skipped silently on every 0.45 deploy, then applied out of order by the first deploy after an upgrade to 1.x | applied out of order, silently (drizzle-kit 1.0's `check` and `generate` refuse branches whose changes conflict; `migrate()` does not check the order) | refused with the names; on 1.x `allowOutOfOrder` applies it |
| an INVALID index from a failed `CREATE INDEX CONCURRENTLY` | not checked | not checked | refusal before any change, with the fix command; an index another session is building right now is not refused, nor one listed in `ignoreInvalidIndexes` |
| `CREATE INDEX CONCURRENTLY` in a migration | fails: all pending migrations run in one transaction ([#860](https://github.com/drizzle-team/drizzle-orm/issues/860), open) | the same up to 1.0.0-rc.6; from rc.7 (not published yet) a file whose first line is `-- drizzle:no-transaction` runs statement by statement and continues where it stopped | `-- pg-migrate:no-transaction` header, or drizzle's own `-- drizzle:no-transaction`; after the build, the check that no index was left INVALID or skipped by name |
| what it needs | nothing beyond drizzle-orm | nothing beyond drizzle-orm | drizzle-orm and `pg` (node-postgres only), one session: a direct connection or a session-mode pooler |

Other tools for safe Postgres migrations solve neighboring problems. Each row comes from the tool's own documentation
or source (read 2026-12-07; drizzle-kit 0.31.11):

| Tool | What it is | Where it does more than pg-migrate | With a drizzle-kit folder |
|---|---|---|---|
| [`drizzle-kit migrate`](https://orm.drizzle.team/docs/drizzle-kit-migrate) | drizzle's CLI: reads the folder and the migrations table, applies what's new | no extra dependency; since 0.31.11, `drizzle-kit check` warns about journal timestamps that can cause a skip (a warning: the exit code does not change), and it exits 1 when two snapshots point to the same parent; drizzle-kit 1.0's `check` and `generate` refuse branch migrations whose changes do not commute ("Conflicting migrations detected", `generate --fix-conflicts`) | the same migrator as `migrate()` (with the `pg` driver, drizzle-kit 0.31.11 imports it from `drizzle-orm/node-postgres/migrator`), so the rows of the first table apply to it too; `repro/5-drizzle-kit-migrate.mjs` runs two of them through `drizzle-kit migrate` 0.31.11 and 1.0.0-rc.6 (two runs at once, a migration merged late) with the same outcomes |
| [squawk](https://squawkhq.com/docs/) | a linter for migration SQL, usually run on pull requests | dozens of rules checked before anything runs, such as `require-concurrent-index-creation`, `adding-not-nullable-field` and [`require-lock-timeout`](https://squawkhq.com/docs/require-lock-timeout) | complements it: lint drizzle-kit's `.sql` files with squawk in CI, run them with pg-migrate on deploy. Two rules need a decision: `require-lock-timeout` flags every file without its own `SET lock_timeout` (with pg-migrate the runner sets it, so turn the rule off), and [`prefer-robust-stmts`](https://squawkhq.com/docs/prefer-robust-stmts) asks for `IF NOT EXISTS`, which is safe for a `CONCURRENTLY` build only because pg-migrate checks, before it records the step, that an index Postgres skipped by name is valid and has the statement's definition |
| [pgroll](https://github.com/xataio/pgroll) | zero-downtime, reversible migrations: views serve the old and the new schema at the same time, with `start`, `complete` and `rollback` | real zero-downtime column changes and instant rollback, which pg-migrate's expand/contract phases leave to you; `lock_timeout` by default (500 ms, [`--lock-timeout`](https://github.com/xataio/pgroll/blob/main/docs/cli/README.md)); batched backfills | keeps drizzle-kit as the generator, per pgroll's [ORM guide](https://github.com/xataio/pgroll/blob/main/docs/guides/orms.mdx): each generated `.sql` file is translated with [`pgroll convert`](https://github.com/xataio/pgroll/blob/main/docs/cli/convert.mdx), and pgroll applies its own files, not the folder |
| [Atlas](https://atlasgo.io/versioned/apply) | schema-as-code and versioned migrations; the drizzle documentation lists it as [option 6](https://orm.drizzle.team/docs/migrations) (`drizzle-kit export`, then Atlas) | `migrate apply` takes an advisory lock (a second run waits up to `--lock-timeout`, 10 s by default, then fails); `-- atlas:txmode none` per file for `CONCURRENTLY`; refuses a file older than the last applied one by default (`--exec-order linear`); `atlas migrate lint` (part of the paid [Atlas Pro](https://atlasgo.io/versioned/lint)) | replaces the folder: Atlas plans from the schema drizzle-kit exports and applies its own migration directory |
| [reshape](https://github.com/fabianlindfors/reshape) | the same model as pgroll: views and triggers keep the old and the new schema usable during a rollout, with `migration start`, `complete` and `abort`; migrations in TOML or JSON | zero-downtime schema changes, as with pgroll | replaces the folder with its own migration files |
| [graphile-migrate](https://github.com/graphile/migrate) | roll-forward SQL migrations with `current.sql`, `watch` and `commit` | fast local iteration; refuses an edited committed migration by hash (pg-migrate only logs an edited one); `--! no-transaction`; `migrate` runs under `pg_try_advisory_lock`, and a second run fails at once ([`src/pgReal.ts`](https://github.com/graphile/migrate/blob/main/src/pgReal.ts)) | replaces drizzle-kit's migrations rather than running them |
| a few lines around `migrate()` | a loop over `pg_try_advisory_lock` in your own deploy script and `SET LOCAL lock_timeout` in the migration files | no dependency at all | enough while no migration needs `CONCURRENTLY` (drizzle up to 1.0.0-rc.6) and branches merge in order; poll the lock, because a session blocked in `pg_advisory_lock` holds a snapshot, and a `CREATE INDEX CONCURRENTLY` run under that lock deadlocks with it (40P01) and leaves an INVALID index; `SET` without `LOCAL` outlives the migration on a pooled connection; drizzle runs every pending migration in one transaction (from 1.0.0-rc.7 on, each in its own), and nothing in those lines checks INVALID indexes or the order of merged migrations |

A migration lock alone is not new: [Flyway](https://github.com/flyway/flyway/blob/main/flyway-database/flyway-database-postgresql/src/main/java/org/flywaydb/database/postgresql/PostgreSQLAdvisoryLockTemplate.java),
[Prisma Migrate](https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production) and
[node-pg-migrate](https://salsita.github.io/node-pg-migrate/cli) take an advisory lock, and
[Liquibase](https://docs.liquibase.com/secure/user-guide-5-1/what-is-the-database-changelog-lock-table) a lock table.
They run their own migration formats, not drizzle-kit's folder and migrations table. The other safety checks are not new
either: in Rails, [strong_migrations](https://github.com/ankane/strong_migrations) sets `lock_timeout`, retries on
it (`lock_timeout_retries`) and can drop an invalid index before a migration runs again (`remove_invalid_indexes`),
and [safe-pg-migrations](https://github.com/doctolib/safe-pg-migrations) sets `lock_timeout` and retries a statement
that hit it up to five times. pg-migrate brings these ideas to a drizzle-kit folder.

If you are starting from scratch and need zero-downtime column changes, pgroll or reshape is the stronger choice; if
you are ready to let another tool own the migrations, Atlas covers the lock, per-file transactions and linting. If
you want to keep drizzle-kit as the source of your migrations, pg-migrate and squawk together cover the deploy and the
review.

**Reproduce it yourself.** [`repro/`](repro/README.md) runs four rows of the first table against a throwaway
Postgres with one command (`sh repro/run.sh`): an INVALID index after a failed `CREATE INDEX CONCURRENTLY` and its
`IF NOT EXISTS` retry, two migrators at once, the lock queue behind a long transaction, and a migration merged after a
newer one (including the upgrade of such a database to drizzle-orm 1.x), each with drizzle-orm's `migrate()` (0.45.4
and 1.0.0-rc.6) and then with pg-migrate; a fifth script runs two of them through `drizzle-kit migrate` (0.31.11 and
1.0.0-rc.6).

## What it does

- Applies a drizzle-kit 0.x or 1.x folder with drizzle's own migrator, hashes and migrations table, so a database
  migrated by drizzle and one migrated by pg-migrate agree ([Requirements](#requirements)).
- Takes a session advisory lock with a wait ceiling, checks that its own backend holds it, then sets
  `lock_timeout`; optional retries on 55P03
  ([`runMigrations`](#runmigrationsclient-options--promisemigrationreport)).
- Refuses before any change on INVALID indexes (not on one another session is building right now) and on
  migrations drizzle would skip (0.45) or apply out of order (1.x) ([Failure behavior](#failure-behavior)).
- Runs a migration outside a transaction (`CREATE INDEX CONCURRENTLY`) or in batches (backfills), chosen by a
  header line in the migration file ([Migration file headers](#migration-file-headers)).
- Expand/contract phases for rollouts where old and new code run side by side
  ([Migration file headers](#migration-file-headers)).
- A read-only plan with the lock each statement takes, and a schema drift check against drizzle-kit snapshots
  (0.x and 1.x)
  ([`planMigrations`](#planmigrationsclient-options-and-formatmigrationplanplan),
  [`detectSchemaDrift`](#detectschemadriftclient--migrationsfolder-schema-ignoretables-migrationsschema-migrationstable-)).
- The same migrations over a schema per tenant
  ([`runMigrationsForSchemas`](#runmigrationsforschemasclient--schemas-continueonerror-migrateoptions-)).
- A command-line tool, `pg-migrate migrate|plan|drift`: the connection from the environment only, one exit code per
  outcome, a JSON report with a shipped JSON Schema, a ready GitHub Actions step ([Command line](#command-line)).

## Contents

- [Deploy failures, one by one](#deploy-failures-one-by-one)
- [Requirements](#requirements)
- [Command line](#command-line)
- [Quick start](#quick-start)
- [API](#api)
- [Guarantees & limits](#guarantees--limits)
- [Failure behavior](#failure-behavior)
- [Testing & development](#testing--development)

## Deploy failures, one by one

drizzle-orm's `migrate()` is fine on a laptop. In a deployment it meets two replicas starting at once, a long
transaction holding a table, a failed `CREATE INDEX CONCURRENTLY`, a migration branch merged after a newer one, and
a pod killed mid-run. This package runs the same migrations (same folder, same migrations table, same hashes) with:

| Problem | What the package does |
|---|---|
| two migrators at once | a session advisory lock; the second waits with a ceiling (`lockWaitMs`) and logs who holds the lock every 30 s |
| a migration waits forever behind a long transaction and blocks every query queued behind it | `lock_timeout` (5 s; 10 min for steps outside a transaction) set after the lock is taken; optional retry on 55P03 |
| an INVALID index left by a failed `CREATE INDEX CONCURRENTLY` | refusal before any change, with the exact `REINDEX`/`DROP` command (`DROP` when a migration that is not applied creates it without `IF NOT EXISTS`, `ATTACH PARTITION` for a partitioned index created `ON ONLY`); an index another session is building right now is not refused |
| `CREATE INDEX … IF NOT EXISTS` skips any relation with that name: an INVALID index, a valid one with another definition | a step outside a transaction is recorded only if the index Postgres skipped to is valid and has the statement's definition, in whatever schema |
| drizzle 0.45 silently skips a migration whose timestamp is older than the last applied one; drizzle 1.x silently applies it out of order | refusal with the names of such migrations (on 1.x, `allowOutOfOrder` applies them with a log line) |
| `CREATE INDEX CONCURRENTLY` cannot run in a transaction (drizzle up to 1.0.0-rc.6 runs everything in one) | `-- pg-migrate:no-transaction` header, or drizzle's own `-- drizzle:no-transaction`: statement by statement in autocommit, recorded in the migrations table as drizzle would |
| a backfill `UPDATE` locks the whole table | `-- pg-migrate:batched`: repeated in chunks until zero rows, with an optional cap on the runs (`max=N`) |
| new code needs the old schema during rollout | expand/contract phases |
| "Failed query: …" without the reason | the Postgres message, `detail` and `hint` in the error text |
| a dead pod's session or a server break crashes or hangs the deploy | `signal`, `'error'` listener, cleanup that never hides the original failure |

Plus a read-only plan with the lock each statement takes, a schema drift check against drizzle-kit snapshots, and a
schema-per-tenant runner.

## Requirements

- Node.js ≥ 24; Postgres 15, 16, 17, 18, 19 (the full suite runs on each; below 15 not tested); `pg ^8.18.0` (node-postgres), optionally `@types/pg >=8.15.0`.
- `drizzle-orm >=0.45.2 <0.46 || >=1.0.0-rc.6 <2`, with the drizzle-kit of the same line. The folder layout must
  match the installed drizzle-orm: each drizzle line reads only its own layout, so anything else is a refusal
  before the first query (a folder with both layouts, or neither, too).
- CommonJS package with type declarations. drizzle-orm 1.x is ESM-only; the package loads it with Node's
  `require()` of ES modules. The public types do not mention drizzle types, and the sources are type-checked
  against both lines.

```sh
pnpm add @hoshinotatsuya/pg-migrate drizzle-orm pg
pnpm add -D drizzle-kit @types/pg
```

| | drizzle-orm 0.45 + drizzle-kit 0.x | drizzle-orm 1.x (1.0.0-rc.6 and later) + drizzle-kit 1.x |
|---|---|---|
| folder | `meta/_journal.json` + `NNNN_name.sql` (+ `meta/NNNN_snapshot.json`) | one folder per migration: `<14-digit UTC timestamp>_<name>/migration.sql` + `snapshot.json` |
| migrations table | `id, hash, created_at` | `id, hash, created_at, name, applied_at`, from 1.0.0-rc.7 on also `error_statement, error, applied_statements` (below); a 0.45 table is upgraded in place on the first run (below) |
| which migrations are pending | newer than the last applied `created_at` | every one whose name is not in the table, or whose row says it stopped halfway |
| a migration older than the last applied one | refused: drizzle 0.45 would skip it on every deploy (and the first deploy after an upgrade to 1.x would apply it out of order) | refused by default: drizzle would apply it out of order; `allowOutOfOrder: true` applies it with a log line |
| steps over timestamps that do not increase in folder order | refused (drizzle would skip inside a step) | allowed (a step is applied by name) |
| `planMigrations(...).outOfOrder` | always empty | the pending migrations older than the last applied one |
| `detectSchemaDrift` | the snapshot of the last applied migration | the schema rebuilt from the base snapshot and the diffs of the applied migrations (below) |
| tested | the whole suite (`jest.config.js`) | the whole suite again (`jest.drizzle-1.config.js`), plus a real drizzle-kit 1.0.0-rc.6 folder against drizzle's own `migrate()` in both directions |

**A 0.45 migrations table under drizzle-orm 1.x** is upgraded in place, as drizzle-orm 1.x itself does: the `name`
and `applied_at` columns are added and every row gets the name of its folder migration, by drizzle's own rules
(the row's `created_at` truncated to whole seconds, then the hash). pg-migrate does it itself, under its advisory
lock, in one transaction, after the refusal checks and before `beforeMigrate`: drizzle upgrades with the list of
migrations it is given, and pg-migrate gives it one step at a time. The upgrade was chosen over a refusal because
it is additive: drizzle-orm 0.45 still reads and writes the upgraded table (it selects and inserts only `id, hash,
created_at`), so a rollback of the application keeps working (unless a migration stopped halfway, see below). Two cases are refused instead, with nothing changed:
a row that matches no folder migration (drizzle refuses it as well; usually another application sharing the
table), and, after the upgrade, a row without a name whose hash is a migration not applied by name (written by a
rolled-back 0.45 version; drizzle 1.x would apply that migration a second time). The refusal prints the `UPDATE`
that records the name.

**`detectSchemaDrift` on a drizzle-kit 1.x folder** rebuilds the schema itself. drizzle-kit 1.x writes a full
snapshot only for the first migration; every later `snapshot.json` is a list of changes against its parent
(creates, drops, alters and renames that move the entities referring to the renamed one, several parents after a
merge). pg-migrate replays them in drizzle-kit's order, for the migrations **applied** in the database, without
drizzle-kit installed: renamed tables, columns, enums and schemas carry their columns, indexes and constraints, and
two branches applied before their merge migration both count. The replay is checked entity by entity against
drizzle-kit 1.0.0-rc.6's own reconstruction of a real folder (renames of every kind, drops, a merge, a custom
migration). Anything it cannot replay is a refusal, never a partial schema: a snapshot version other than 10
(older folders: `drizzle-kit up`), an entity type drizzle-kit 1.0 does not have, a missing parent, a migration
applied while its parent is not. A migration folder without `snapshot.json` (written by hand) is not part of the
history, as for drizzle-kit itself, so what it changed is reported as drift.

**A migration that stopped halfway.** From 1.0.0-rc.7 on, drizzle records a `-- drizzle:no-transaction` migration
statement by statement: its row is in the table before the migration is applied, and `applied_statements` holds what is
done. pg-migrate does not count such a row as applied. It continues after the applied statements, with drizzle's own
hashes, so either migrator can finish what the other started; the plan lists only the statements left. If the statement
that failed was an index build, the INVALID index has to be dropped, not rebuilt: drizzle-kit writes it without
`IF NOT EXISTS`, and the repeat would fail with "already exists". The refusal prints the `DROP INDEX` command. If the
connection is lost after a statement and before its record, nobody can tell that it was applied: the next run repeats
it and fails with "already exists" (drizzle has the same gap). Check the database, then add the statement to
`applied_statements` or drop what it made. When the record itself fails (the migrations table is locked), the error
prints the `UPDATE` that makes it.

If an applied statement was edited since, or the first line was removed, the run is refused before any change (reason
`partially-applied`). pg-migrate 0.12 and earlier read such a row as applied and skipped the rest of the migration:
upgrade pg-migrate before drizzle-orm 1.0.0-rc.7. After a rollback to drizzle-orm 0.45 such a row is a refusal: 0.45
takes it as applied, so finish the migration with 1.x first.

**A transaction per step.** From 1.0.0-rc.7 on, drizzle applies every migration in its own transaction. pg-migrate keeps
its own rule on every version: consecutive pending transactional migrations are one step, share one transaction and are
applied all or none (a no-transaction or batched migration between them starts a new step), unless `transactionPerMigration` is set. The exception is a step with a file that ends the transaction itself
(`COMMIT`, usually to get a `CREATE INDEX CONCURRENTLY` out of it): pg-migrate then leaves transactions to drizzle, and
what was committed before a failure stays, and the error says so.
One consequence: a value added with `ALTER TYPE … ADD VALUE` can't be used before it is committed, so with the migration
that uses it pending in the same run, Postgres answers "unsafe use of new value" and the step is rolled back
(Postgres 17 and later allow it for a type created in the same step). drizzle up to 1.0.0-rc.6 fails the same way; with
rc.7 it works. Set `transactionPerMigration: true` (`--transaction-per-migration`) for that run.

**drizzle-orm 1.x is a release candidate** (`latest` on npm is still 0.45). The 1.x support is tested against
1.0.0-rc.6. rc.7 is not published yet: its table and protocol are taken from the source of its branch (read
2026-12-22) and tested against a separate implementation of them, not against the package. The internals pg-migrate
relies on (`migrate` of `drizzle-orm/pg-core`, the migrations table shape) may still change before 1.0.

## Command line

The package ships a `pg-migrate` bin over the same library: no deploy script to write. Install it next to
drizzle-orm (as a devDependency, so the lockfile pins it; without `-D` if it runs in an image built with `--omit=dev`)
and run the installed copy:

```sh
npm i -D @hoshinotatsuya/pg-migrate
npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations
npx --no-install pg-migrate plan --folder ./drizzle --fail-if-pending   # exit 10 when something is pending
npx --no-install pg-migrate plan --folder ./drizzle --fail-if-edited    # exit 10 when an applied migration changed
npx --no-install pg-migrate drift --folder ./drizzle                    # exit 10 on drift
```

<!-- cli-help: pg-migrate --help -->
```text
Usage: pg-migrate <command> [options]

Runs a drizzle-kit migrations folder with drizzle's own migrator, under an advisory lock
and lock_timeout, refusing INVALID indexes and skipped or out-of-order migrations before
any change.

Commands:
  migrate   apply pending migrations
  plan      show what migrate would run and the lock each statement takes (read-only)
  drift     compare the database with the drizzle-kit snapshots of the applied migrations

Connection (never on the command line):
  --url-env NAME             env var with the connection URL (default: DATABASE_URL);
                             a URL without password plus PGPASSWORD also works
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --connect-timeout-ms N     keep retrying until N ms (default: 60000)

Common:
  --folder DIR               the drizzle-kit output folder (required)
  --migrations-schema NAME   journal schema (default: drizzle)
  --migrations-table NAME    journal table (default: __drizzle_migrations)
  --project-dir DIR          where drizzle-orm is resolved from (default: current directory)
  --format text|json         result on stdout (default: text); --json is short for --format json
  --json-file PATH           also write the JSON report to PATH
  --log-format text|json     progress lines on stderr (default: text)
  --debug                    stack traces in error output (secrets still removed)
  -h, --help                 this text; `pg-migrate <command> --help` for the command's options
  -v, --version              versions of pg-migrate, drizzle-orm (and where from), Node.js

Exit codes:
  0 done   2 usage   3 cannot connect   4 lock wait exceeded   5 refused before any change
  6 failed during a migration (state reported)   7 outcome unknown (run `plan` before retrying)
  8 interrupted (state reported)   10 drift found / pending or edited (plan --fail-if-…)
  11 drift could not be determined   1 internal error
```

<!-- cli-help: pg-migrate migrate --help -->
```text
Usage: pg-migrate migrate --folder DIR --lock-key KEY [options]

Applies pending migrations under the advisory lock.

  --lock-key KEY                       advisory lock key, one per application sharing the
                                       database (required; use the key of your current
                                       deploy script when switching to the CLI)
  --lock-key-hash hashtext|int8        (default: hashtext)
  --lock-wait-ms N                     ceiling on waiting for the lock (default: 900000)
  --lock-poll-ms N                     (default: 2000)
  --lock-timeout-ms N                  lock_timeout of migration statements (default: 5000)
  --no-transaction-lock-timeout-ms N   lock_timeout of no-transaction steps (default: 600000)
  --lock-timeout-attempts N            attempts of a step refused by lock_timeout (55P03),
                                       the first included (default: 1 = no retry)
  --lock-timeout-backoff-ms N          first pause between attempts, doubled each time,
                                       with jitter (default: 0)
  --statement-timeout-ms N             statement_timeout for the run (default: not set)
  --idle-in-transaction-timeout-ms N   (default: not set)
  --schema NAME                        schema checked for INVALID indexes (default: public)
  --invalid-index-schema NAME          one more schema to check (repeatable)
  --ignore-invalid-index SCHEMA.INDEX  an INVALID index that does not refuse (repeatable)
  --cleanup-invalid-indexes            drop INVALID indexes a failed no-transaction step left
  --transaction-per-migration          one transaction per migration
  --phase expand|contract              expand/contract phases (default: phases ignored)
  --allow-out-of-order                 drizzle-orm 1.x: apply a migration older than the last
                                       applied one instead of refusing
  --slow-migration-ms N                warn about steps slower than N ms (default: 60000)

Connection (never on the command line):
  --url-env NAME             env var with the connection URL (default: DATABASE_URL);
                             a URL without password plus PGPASSWORD also works
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --connect-timeout-ms N     keep retrying until N ms (default: 60000)

Common:
  --folder DIR               the drizzle-kit output folder (required)
  --migrations-schema NAME   journal schema (default: drizzle)
  --migrations-table NAME    journal table (default: __drizzle_migrations)
  --project-dir DIR          where drizzle-orm is resolved from (default: current directory)
  --format text|json         result on stdout (default: text); --json is short for --format json
  --json-file PATH           also write the JSON report to PATH
  --log-format text|json     progress lines on stderr (default: text)
  --debug                    stack traces in error output (secrets still removed)
```

`--lock-key` is required, as in the library: when switching from a deploy script, use the key it used, so a CLI run
and a script run during the same rolling deploy still exclude each other. Not in the CLI (library only):
`beforeMigrate`/`afterMigrate` hooks, `runMigrationsForSchemas`, a custom `log`.

**Exit codes** (`EXIT_CODE`, exported):

<!-- exit-codes -->
| Code | Meaning | Changed anything? |
|---|---|---|
| 0 | done: applied, or nothing pending; plan built; no drift | as reported (`changed`) |
| 1 | internal error (a bug; also Node.js's own code for a crash) | unknown |
| 2 | usage: flags, environment (also a URL with an `@` after the host part), drizzle-orm missing or of another version, a report path that cannot be written or is a directory | no (the database was not contacted) |
| 3 | cannot connect within `--connect-timeout-ms`, or a permanent connect error (a wrong or missing password, no `CONNECT` privilege, missing database, TLS) | no |
| 4 | the advisory lock was not obtained within `--lock-wait-ms`; retry later | no |
| 5 | refused before any change: INVALID index, skipped or out-of-order migration, folder layout, lock held by another backend, … | no |
| 6 | a step failed; the steps applied before it and the failed step are reported | yes, as reported |
| 7 | the connection was lost while a step ran: whether it committed is unknown; run `pg-migrate plan` before retrying | unknown |
| 8 | stopped by SIGINT/SIGTERM: a step left unstarted, the lock wait, the connection, or `plan`/`drift` (read-only); the state is reported | as reported |
| 10 | findings: drift found, `plan --fail-if-pending` with pending migrations, `plan --fail-if-edited` with edited ones | no |
| 11 | drift could not be determined (snapshots that cannot be read or replayed) | no |

`1` is never "findings": Node.js exits with 1 on a crash, and a check whose findings code is the crash code cannot
tell the two apart. A pipeline can act per code: 3 and 4 retry, 5 needs a fix and has nothing to undo, 6 needs a
look at what is applied, 7 needs `plan` before a retry, 8 reruns. Every command shares 1, 2, 3 and 8, and a folder
that cannot be read (no migrations, a journal with no entries, the other drizzle line) is 5 for `plan` and `drift`
as for `migrate`.

**Output.** The result goes to stdout (`--format text`, or `--format json` / `--json`), progress lines to stderr
(`--log-format json` for log shippers: `{"ts","level","tool","msg"}` per line, each message scrubbed before it is
serialised). In JSON mode the document is printed on every path, usage errors included (`--help` and `--version`
print text); `--json-file PATH` writes the same document atomically (a path that cannot be written, or is a
directory, is exit 2 before connecting; should the final rename still fail, stderr says so and the exit code stays
the run's). A reader that closes the pipe early (`| head -1`) neither stops the run nor changes its exit code. The document has `schemaVersion: 1` and is described by the JSON Schema shipped in the
package (`@hoshinotatsuya/pg-migrate/schema/report.v1.json`): `outcome`, `exitCode`, `changed` (`null` when unknown),
`connection` (host, port, database, user, the variable it came from — never the URL), `drizzle` (version, line, from
the project or from pg-migrate's install), `applied` steps, `failedStep` (its migrations, `failedTag` — the one that
failed, also inside one transaction of several — and the INVALID indexes it left), `signal`,
and `error` (`reason`, `message`, `sqlState`, `detail`, `hint`). `plan` adds `pending` and `plan` (with
`outOfOrder` and `edited`), `drift` adds `drift`. Within a `schemaVersion` fields are not removed or retyped; treat an unknown `outcome` as a failure.

**The connection comes from the environment only.** A connection string on the command line is visible in the
process list and CI logs, so it is refused (exit 2) and never echoed. `--url-env NAME` names the variable (default
`DATABASE_URL`); `--pg-env` uses `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` (`PGHOST` and `PGDATABASE`
must be set: node-postgres would silently fall back to localhost). An unset or empty variable is exit 2 (an unset
GitHub secret expands to an empty string), and so is a value that is not a `postgres://`/`postgresql://` URL (without
a scheme node-postgres reads most of the password as the database name) or has an `@` after the host part (an
unencoded `/`, `?` or `#` in the password: `postgres://app:5544/xy@db/app` would be host `app`, port `5544`). The safest form is a URL without the password
in a plain variable and the password in `PGPASSWORD` from a secret store: a URL printed by any other tool then leaks
nothing. In a Kubernetes job put both in `env` from a `secretKeyRef`, not in `args`. Everything the CLI prints (stdout,
stderr, the report file) passes one scrubber that removes the URL, the password raw, percent-encoded, decoded and
JSON-escaped, `password=` query values and `PGPASSWORD`; errors are printed by their fields, never as inspected objects, and stack
traces only with `--debug`. Every occurrence is replaced, including inside words of the CLI's own messages: a very
short password garbles the text where it matches (safety over readability). A wrong password, a missing database and a TLS failure are not retried (exit 3 at once);
an unreachable host is retried until `--connect-timeout-ms` (default 60 s). With `sslmode=require` node-postgres 8
verifies the certificate as `verify-full` does; its multi-line warning becomes one stderr line.

**drizzle-orm under npx.** The migrator is drizzle's, so the CLI runs only with the drizzle-orm the project uses: it
finds the project's copy (from `--project-dir`, default the current directory) and the copy pg-migrate itself loads,
and refuses (exit 2, naming both versions and paths) when they differ. Installed in the project, they are the same.
`npx @hoshinotatsuya/pg-migrate@<version>` from the npx cache (pg-migrate not in the project) loads the cache's own
drizzle-orm and is refused when the project has another version; use `npx -p drizzle-orm@<your version> -p
@hoshinotatsuya/pg-migrate@<version> pg-migrate …` there, or better install it. In a monorepo run it from the package
that owns the migrations or pass `--project-dir`. Keep `--no-install` (or the scoped name): a bare `npx pg-migrate` in
a project that does not have this package asks the registry for the unscoped package `pg-migrate`, which is not this
one.

**Signals.** In `migrate` the first SIGINT/SIGTERM stops the lock wait at once, or lets the running step finish and
starts no other (exit 8, the applied steps reported); a signal during the last step leaves nothing to stop: exit 0,
with `signal` in the report. A second one terminates the session from a second connection (`pg_terminate_backend`,
waiting up to 5 s for the backend to end) and then closes the socket: the server rolls back a running transaction
and frees the lock before the CLI exits, so a rerun is not refused with exit 4 (closing the socket alone stops
nothing: the server notices only when it next writes, after the statement). A terminated `CREATE INDEX
CONCURRENTLY` leaves an INVALID index that the next run refuses with the fix (exit 7). If the second connection
fails, stderr says the statement may still be running. `plan` and `drift` only read: the first signal stops them
(exit 8).

**GitHub Actions.** A deploy step (the report is kept as an artifact even when the step fails):

<!-- example: examples/ci/github-actions-deploy.yml -->
```yaml
# The deploy step: pg-migrate is a devDependency (pinned by the lockfile), so npx runs the installed copy and
# never downloads. The URL has no password; the password comes from a secret in PGPASSWORD.
- uses: actions/setup-node@v4
  with: { node-version: 24 }
- run: npm ci
- name: Migrate database
  run: >-
    npx --no-install pg-migrate migrate
    --folder ./drizzle
    --lock-key myapp:schema-migrations
    --json-file pg-migrate-report.json
  env:
    DATABASE_URL: ${{ vars.DATABASE_URL_NO_PASSWORD }} # postgres://app_migrator@db.example:5432/app?sslmode=verify-full
    PGPASSWORD: ${{ secrets.MIGRATOR_PASSWORD }}
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: pg-migrate-report, path: pg-migrate-report.json }
```

A pull-request check against a fresh database:

<!-- example: examples/ci/github-actions-pull-request.yml -->
```yaml
# A pull-request check: the migrations apply to a fresh database, the schema matches the drizzle-kit snapshots,
# and a second plan has nothing pending.
jobs:
  migrations:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env: { POSTGRES_PASSWORD: ci-only }
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 2s --health-timeout 2s --health-retries 30
    env:
      DATABASE_URL: postgres://postgres@localhost:5432/postgres
      PGPASSWORD: ci-only
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations
      - run: npx --no-install pg-migrate drift --folder ./drizzle
      - run: npx --no-install pg-migrate plan --folder ./drizzle --fail-if-pending
```

In a POSIX shell, read the code with `|| code=$?` (it also keeps `set -e` from ending the script; inside
`if ! npx …; then` the `$?` is that of the `!`, always 0):

<!-- shell: exit-code -->
```sh
set -e
code=0
npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations || code=$?
echo "pg-migrate exit code: $code"
```

In PowerShell, `$LASTEXITCODE`; in cmd.exe, `%errorlevel%`, and quote the whole
assignment there (`set "DATABASE_URL=postgres://app@db:5432/app?sslmode=verify-full"`) or `&` in the query string
ends the command. Tested on Linux and macOS, in a flat `node_modules` and in a pnpm install; Windows shells and signals and Yarn PnP are
not tested.

## Quick start

<!-- the code below is examples/quick-start.ts, type-checked and run against Postgres in the test suite -->
<!-- example: examples/quick-start.ts -->
```ts
import { connectWithRetry, type MigrationReport, runMigrations } from '@hoshinotatsuya/pg-migrate';

/**
 * A deploy step (init container, release job): wait for the database, apply pending drizzle-kit
 * migrations under an advisory lock, close the connection. Connect directly to Postgres or through a
 * pooler in SESSION mode — the lock and lock_timeout are session-level.
 */
export async function migrate(
  connectionString: string,
  migrationsFolder: string, // the drizzle-kit output folder (0.x: meta/_journal.json, 1.x: one folder per migration)
  log: (line: string) => void = console.log,
  signal?: AbortSignal, // e.g. aborted on SIGTERM
): Promise<MigrationReport> {
  const client = await connectWithRetry({ connectionString }, 60_000, 2_000, log, signal ? { signal } : {});
  try {
    const report = await runMigrations(client, {
      lockKey: 'billing:schema-migrations', // one key per application sharing the database
      migrationsFolder,
      log,
      lockTimeoutMs: 5_000, // set after the lock and the check that this session holds it
      ...(signal ? { signal } : {}),
    });
    log(`migrations applied: ${report.steps.length} step(s) in ${report.durationMs} ms`);
    return report;
  } finally {
    await client.end();
  }
}
```

Call it from the deploy step that runs before the new version starts (Kubernetes init container or job, release
phase, CI step). Connect **directly to Postgres** or through a pooler in **session mode**: the advisory lock and
`lock_timeout` are session-level, and in transaction mode the statements of one run can land on different server
connections. Right after taking the lock, the package checks once that its own backend holds it and refuses
otherwise, naming the backend the lock stayed on. That check catches a transaction-mode pooler only when the probe
lands on another server connection; PgBouncer reuses server connections last-in, first-out, so a lone migrator often
gets the same one back, the check passes, and a later statement moves under load. Behind such a pooler the outcome
is undefined: do not point the migrator at one. RDS Proxy pins a client to its server connection once it sees
`pg_try_advisory_lock` or `set_config` ([pinning conditions](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy-pinning.html)),
so the migrator works through it, without multiplexing for that connection.

The application itself can keep any driver (postgres.js, `neon-http`, …): only the deploy step needs `pg` and a
direct connection string. On Neon that is the connection string without `-pooler` in the host name (the pooled one
is PgBouncer in transaction mode); on Supabase, the direct connection or the shared pooler's session mode (port 5432,
not the transaction mode on 6543).

Before switching an existing project from a migrator without these checks, look for INVALID indexes once — the
first deploy will refuse on them. Three INVALID states are not a failed build: an index another session is building
right now (`being_built`; not refused; another role's build shows only with `pg_read_all_stats`), the index of a
partitioned table created `ON ONLY` (`partitioned`; valid once every partition has an index attached,
`ALTER INDEX … ATTACH PARTITION`; refused with those commands unless listed in `ignoreInvalidIndexes` or created by a migration that stopped halfway and
still has to attach the partitions), and the
leftover of a failed `REINDEX CONCURRENTLY` (`reindex_leftover`; a log line with its `DROP`):

```sql
SELECT i.indexrelid::regclass AS index, c.relkind = 'I' AS partitioned,
       EXISTS (SELECT 1 FROM pg_stat_progress_create_index p
                WHERE p.datid = (SELECT oid FROM pg_database WHERE datname = current_database())
                  AND p.index_relid = i.indexrelid) AS being_built,
       c.relname ~ '_cc(new|old)[0-9]*$' AS reindex_leftover
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE NOT i.indisvalid;
```

## API

### `runMigrations(client, options)` → `Promise<MigrationReport>`

Order inside: the folder is read as the installed drizzle-orm reads it (a layout of the other line is a refusal
before any query) → advisory lock (`pg_try_advisory_lock` in a loop, ceiling `lockWaitMs`) → the check that this
session holds it → `lock_timeout` →
refusal on INVALID indexes and on migrations drizzle would skip (0.45) or apply out of order (1.x) → on 1.x, the
in-place upgrade of a 0.45 migrations table → `beforeMigrate` → the order check again → migrations → INVALID check
after applying →
`afterMigrate` → in `finally`: roll back a transaction a hook left, `RESET` the session settings, release the lock
(each cleanup step is attempted even if the previous one failed, and a cleanup failure never replaces the original
error). The report: `steps` (`{ tags, kind, durationMs, rows?, batches? }`), `deferred` (contract migrations
postponed in the `expand` phase), `durationMs`.

`client` is a connected `pg.Client` (not a pool — one session for the whole run). Options (`MigrateOptions`;
defaults in `MIGRATE_DEFAULTS`):

| Option | Default | Meaning |
|---|---|---|
| `lockKey` | required | advisory lock key, e.g. `'<app>:schema-migrations'`; one per application sharing the database. Empty or with surrounding spaces — refused |
| `migrationsFolder` | required | drizzle-kit output folder: 0.x layout with drizzle-orm 0.45, 1.x layout with drizzle-orm 1.x ([Requirements](#requirements)) |
| `log` | required | `(line) => void` for progress, waits and warnings |
| `lockTimeoutMs` | 5 000 | `lock_timeout` of migration statements, set after the lock. Postgres applies it to each lock acquisition separately: a statement that locks two tables can hold the queue twice. Keep it above `deadlock_timeout` (1 s by default): only after that time does Postgres cancel an autovacuum that holds the table, and a shorter `lock_timeout` gives up first |
| `lockWaitMs` | 900 000 (15 min) | ceiling on waiting for the advisory lock; then a refusal naming the holder |
| `lockPollMs` | 2 000 | lock poll interval (`> 0`, ≤ 2³¹−1) |
| `lockKeyHash` | `'hashtext'` | `LOCK_KEY_HASH.hashtext` (32 bits) or `.int8` (first 64 bits of md5). Switching changes the lock: switch when no old migrator runs |
| `migrationsSchema`, `migrationsTable` | `drizzle`, `__drizzle_migrations` | the drizzle migrations table. The default one is shared by every application of the database that did not set its own — drizzle 0.45 applies only migrations newer than its last row, and drizzle 1.x refuses to upgrade it while it has rows of another application: give each application its own |
| `schema` | `public` | schema checked for INVALID indexes (does **not** move the journal). Also checked: `migrationsSchema` and every schema the folder's migrations create (`CREATE SCHEMA`) or rename to |
| `invalidIndexSchemas` | — | more schemas to check for INVALID indexes (a schema the application uses but no migration of the folder creates) |
| `ignoreInvalidIndexes` | — | INVALID indexes that do not refuse the deploy, as `schema.index` (unquoted): a partitioned index created `ON ONLY` while its partitions are being attached, or one being fixed by hand. Each gets a log line on every run; do not list an index a migration of the folder builds |
| `beforeMigrate`, `afterMigrate` | — | `(client) => Promise<void>` under the lock, before/after migrations (baseline adoption, catalog checks). A hook that leaves an open or aborted transaction is a refusal |
| `signal` | — | aborts waiting for the lock and prevents migrations from starting; a running drizzle migration is not interrupted (closing the connection makes the server roll it back) |
| `statementTimeoutMs`, `idleInTransactionTimeoutMs` | not set | session ceilings for the run, reset afterwards |
| `lockTimeoutRetry` | off | `{ attempts, backoffMs }`: retry steps refused by `lock_timeout` (55P03); pause `backoffMs × 2^(attempt−1)` with jitter |
| `noTransactionLockTimeoutMs` | 600 000 (10 min) | `lock_timeout` of non-transactional steps (`CREATE INDEX CONCURRENTLY` waits for every older writer and snapshot) |
| `cleanupInvalidIndexes` | `false` | drop INVALID indexes a failed non-transactional step created, so a retry can rebuild them |
| `transactionPerMigration` | `false` | one transaction per migration instead of one for all pending. By default, as in drizzle up to 1.0.0-rc.6, consecutive pending transactional migrations share one transaction, so an `ACCESS EXCLUSIVE` taken by the first is held until the last commits; with `true`, until its own migration commits |
| `phase` | — | `MIGRATION_PHASE.expand` / `.contract` (below) |
| `slowMigrationMs` | 60 000 | a step slower than this gets a warning line |
| `allowOutOfOrder` | `false` | drizzle-orm 1.x only: apply pending migrations older than the last applied one (a branch merged after a newer one) in folder order, with a log line, instead of refusing. No effect on 0.45, where such a migration is always refused. The other way out, a new timestamp or folder name, makes it a new migration: a database that already has it (a developer's, staging) runs it again |

<!-- example: examples/deploy-options.ts -->
```ts
import {
  LOCK_KEY_HASH,
  MIGRATION_OUTCOME,
  MIGRATION_PHASE,
  type MigrationPhase,
  MigrationRunError,
  runMigrations,
} from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

export async function migratePhase(client: Client, migrationsFolder: string, phase: MigrationPhase) {
  try {
    return await runMigrations(client, {
      lockKey: 'billing:schema-migrations',
      lockKeyHash: LOCK_KEY_HASH.int8, // 64-bit lock key (default: 32-bit hashtext)
      migrationsFolder,
      migrationsSchema: 'billing_meta', // own journal instead of the shared drizzle.__drizzle_migrations
      log: console.log,
      phase, // 'expand' before the new code is rolled out, 'contract' after it
      transactionPerMigration: true, // a late migration's failure does not roll back earlier ones
      lockTimeoutRetry: { attempts: 5, backoffMs: 200 }, // retry steps refused by lock_timeout (55P03)
      cleanupInvalidIndexes: true, // drop INVALID indexes left by a failed CONCURRENTLY step, then retry
      statementTimeoutMs: 10 * 60_000,
      idleInTransactionTimeoutMs: 60_000,
      beforeMigrate: async (c) => {
        // Runs under the lock, in the same session, before any migration (e.g. adopting a baseline).
        await c.query('SELECT 1');
      },
    });
  } catch (error) {
    if (error instanceof MigrationRunError) {
      // error.outcome — MIGRATION_OUTCOME (refused, lock-wait-exceeded, failed, unknown, interrupted,
      // connection-lost), error.reason — REFUSAL_REASON of a refusal, error.applied — the steps this run applied
      // before it stopped, error.failedStep and error.leftInvalidIndexes — the step that failed and what it left.
      if (error.outcome === MIGRATION_OUTCOME.unknown) {
        console.log(`check what is recorded before retrying: ${error.failedStep?.tags.join(', ')}`);
      }
    }
    throw error;
  }
}

export const isExpand = (phase: MigrationPhase): boolean => phase === MIGRATION_PHASE.expand;
```

### Migration file headers

Lines starting with `-- pg-migrate:` at the very top of a migration file (`NNNN_name.sql` of drizzle-kit 0.x,
`migration.sql` of drizzle-kit 1.x; `MIGRATION_DIRECTIVE`). An unknown
directive or parameter is a refusal naming the file — a typo must not silently run a backfill as one `UPDATE`.

```sql
-- pg-migrate:no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS items_status_idx ON items (status)
```

Runs outside a transaction, statement by statement (one statement per `--> statement-breakpoint` block), then
records the migration in the drizzle migrations table with the row drizzle would write. Every statement must be repeatable (`IF NOT EXISTS`): a failure
leaves the finished statements in place without a journal row, and the next deploy runs the file again. An index
left INVALID is refused before the next run and is never recorded as applied.

```sql
-- drizzle:no-transaction
ALTER TABLE items ADD COLUMN status_code integer
--> statement-breakpoint
CREATE INDEX CONCURRENTLY items_status_code_idx ON items (status_code)
```

drizzle's own mark (drizzle-orm 1.0.0-rc.7 and later; its drizzle-kit writes it) means the same here, on every supported
drizzle-orm. As in drizzle, it counts only as the first line of the file; `-- pg-migrate:phase=…` may follow it. On
drizzle-orm 1.x, when the migrations table has drizzle's `applied_statements` column, every finished statement is
recorded, and the next run continues after it, so the statements need not be repeatable (a connection lost between a
statement and its record is the exception, [Requirements](#requirements)). A `SET` is a finished statement too: the next
run is another session and does not repeat it, so write the schema in the names instead of `SET search_path`. On
drizzle-orm 0.45, and in a table without that column (1.0 up to rc.6), a failure leaves no row and the file runs again
from the start, as with `-- pg-migrate:no-transaction`.

`IF NOT EXISTS` compares names only. When Postgres skips `CREATE INDEX … IF NOT EXISTS` because the name exists
(NOTICE 42P07), the step is recorded only if that relation is a valid index of the same table with the definition
the statement describes, wherever it lives; otherwise the step is refused and not recorded. An index built by hand
before the deploy with the same definition passes. The definitions are compared as `pg_get_indexdef` prints them:
the statement's own is built on an empty temporary copy of the table (`CREATE TEMP TABLE … (LIKE …)`) in a
transaction that is rolled back, so the role needs the `TEMP` privilege, and a statement that cannot be built that
way, or read (a comment inside `CREATE … INDEX … ON table`), is refused rather than passed.

```sql
-- pg-migrate:no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS items_status_todo_idx ON items (id) WHERE status IS NULL
```

```sql
-- pg-migrate:batched batch=5000 pause=20 max=1000
UPDATE items SET status = 'new' WHERE id IN (SELECT id FROM items WHERE status IS NULL ORDER BY id LIMIT $1)
```

Each statement is repeated in autocommit until it affects zero rows; `$1` is the batch size (default 1 000, pause
50 ms). Row locks are held for one batch; a failure or cancellation keeps finished batches, and the next run
continues if the statement selects only unprocessed rows. Cannot be combined with `no-transaction`.

Two things the loop cannot see. First, the statement finds the next batch on every run: without an index on the rows
still to do (the partial index above, built by an earlier migration), each run walks past every row already done,
and the backfill gets slower with every batch. Second, "until zero rows" never ends if the application keeps
writing rows the statement selects (new rows with the column still NULL): give new rows the value first (a DEFAULT,
or the application), and set `max=N` to cap the runs of each statement, the final empty one included. A statement that
still changes rows on its N-th run fails the step, with the finished batches kept. Because the empty run counts,
`max=N` covers at most (N − 1) × batch rows: `batch=5000 max=1000` is enough for 4,995,000 rows, not 5,000,000.
`statementTimeoutMs` caps each run.

```sql
-- pg-migrate:phase=contract
ALTER TABLE items DROP COLUMN legacy_status
```

With `phase: 'expand'` (before the new code is rolled out) everything up to the first pending contract migration is
applied and the rest is deferred (`report.deferred`); with `phase: 'contract'` (after the rollout) a refusal if
earlier migrations are still pending. Without `phase`, phases are ignored.

### `planMigrations(client, options)` and `formatMigrationPlan(plan)`

A read-only plan for `deploy --plan`: steps (in a transaction / outside / batched), statements and the lock each
statement takes (`classifyStatementLock`: `CREATE INDEX` — SHARE, blocks writes; `CONCURRENTLY` — SHARE UPDATE
EXCLUSIVE; `ALTER TABLE` — ACCESS EXCLUSIVE; a new table with a foreign key — SHARE ROW EXCLUSIVE on the referenced
table, blocks its writes; `PARTITION OF` — ACCESS EXCLUSIVE on the parent; a new object that names no table this way —
no blocking lock; unknown — "not classified", never "safe"), deferred contract migrations and, on drizzle-orm 1.x,
`outOfOrder`: pending migrations older than the last applied one, which `runMigrations` refuses without
`allowOutOfOrder`, and `edited`: migrations the journal counts as applied whose file text changed since (or a folder
of another application with the same timestamps) — drizzle does not repeat them, the database matches the old text,
`runMigrations` only logs them, and `pg-migrate plan --fail-if-edited` fails on them. A migration that stopped halfway
has `appliedStatements`, how many of its statements are applied, and `statements` lists the rest. Reads the migrations table only (a 0.45 table under 1.x is read as its upgrade would name it),
takes no lock. `formatMigrationPlan` prints a statement without the header lines and comments before it: the header
is shown as the step kind. For three migrations, a table, an index with `-- pg-migrate:no-transaction` and a backfill
with `-- pg-migrate:batched batch=5000 pause=20` (output of `src/statement-lock.db.spec.ts`, drizzle-orm 0.45,
Postgres 17.11, 2026-12-07):

```text
step 1 (transaction): 0000_notes
  0000_notes: CREATE TABLE notes (id serial PRIMARY KEY, status text) — no blocking lock: a new object; existing tables are at most read (ACCESS SHARE, which waits only behind ACCESS EXCLUSIVE)
step 2 (no-transaction): 0001_notes_status_idx
  0001_notes_status_idx: CREATE INDEX CONCURRENTLY IF NOT EXISTS notes_status_idx ON notes (status) — SHARE UPDATE EXCLUSIVE: builds the index without stopping writes; outside a transaction
step 3 (batched): 0002_notes_status_backfill
  0002_notes_status_backfill: UPDATE notes SET status = 'new' WHERE id IN (SELECT id FROM notes WHERE status IS NULL LIMIT $1) — ROW EXCLUSIVE: row locks are held until the end of the transaction: backfill in batches (batched)
```

### `detectSchemaDrift(client, { migrationsFolder, schema?, ignoreTables?, migrationsSchema?, migrationsTable? })`

Compares the live database with the drizzle-kit snapshot (`meta/<idx>_snapshot.json`) of the last **applied**
migration of the folder (on a 1.x folder: the schema rebuilt from the snapshots of the applied migrations,
[how](#requirements)): missing/extra tables, columns, indexes and constraints; column type (after normalising
synonyms), NOT NULL, presence of a DEFAULT, index uniqueness, INVALID indexes. Returns `SchemaDrift[]`
(`{ kind, object, expected?, actual? }`). Limits: a DEFAULT is compared by presence, not expression (a generated
column counts as having one, as the catalog shows it); constraints by name (the primary key by columns), not by
definition; the journal table is ignored.

<!-- example: examples/plan-and-drift.ts -->
```ts
import { detectSchemaDrift, formatMigrationPlan, planMigrations } from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

/** `deploy --plan`: what would run and which locks each statement takes. Reads the journal only. */
export async function printPlan(client: Client, migrationsFolder: string): Promise<void> {
  const plan = await planMigrations(client, { migrationsFolder, phase: 'expand' });
  for (const line of formatMigrationPlan(plan)) {
    console.log(line);
  }
  for (const step of plan.steps) {
    for (const migration of step.migrations) {
      if (migration.statements.some((statement) => statement.lock.blocksWrites)) {
        console.warn(`${migration.tag} blocks writes while it runs`);
      }
    }
  }
}

/** After deploy: the live database against the drizzle-kit snapshot of the last applied migration. */
export async function assertNoDrift(client: Client, migrationsFolder: string): Promise<void> {
  const drift = await detectSchemaDrift(client, { migrationsFolder });
  if (drift.length > 0) {
    throw new Error(drift.map((item) => `${item.kind} ${item.object}`).join('\n'));
  }
}
```

### `runMigrationsForSchemas(client, { schemas, continueOnError?, ...MigrateOptions })`

The same migrations in each schema (schema per tenant), with the journal in that schema and `search_path` set to it
for its migrations. Returns `SchemaRunReport[]` (`applied` / `failed` / `not-started`); a failure is
`MultiSchemaMigrationError` with all reports. Without `continueOnError` the walk stops at the first failure;
`signal` always stops it. A schema created concurrently by another migrator is not a failure.

<!-- example: examples/schema-per-tenant.ts -->
```ts
import { MultiSchemaMigrationError, runMigrationsForSchemas } from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

/** The same migrations in every tenant schema; each schema keeps its own journal. */
export async function migrateTenants(client: Client, migrationsFolder: string, tenants: readonly string[]) {
  try {
    const reports = await runMigrationsForSchemas(client, {
      schemas: tenants.map((tenant) => `tenant_${tenant}`),
      lockKey: 'billing:tenant-migrations',
      migrationsFolder,
      log: console.log,
      continueOnError: true, // try every schema, then report all failures at once
    });
    return reports.map((report) => `${report.schema}: ${report.status}`);
  } catch (error) {
    if (error instanceof MultiSchemaMigrationError) {
      // error.reports: { schema, status: 'applied' | 'failed' | 'not-started', report?, error? }[]
    }
    throw error;
  }
}
```

### `connectWithRetry(config, deadlineMs, intervalMs, log, { signal?, retryable? })` → `Promise<pg.Client>`

Connects with retries until `deadlineMs` (the database may still be starting). Each attempt is bounded by the
remaining time (a host that drops packets would otherwise hold one attempt for the OS TCP timeout), an attempt with
less than `MIGRATE_DEFAULTS.MIN_CONNECT_ATTEMPT_MS` (1 s) left is not started, and `signal` aborts both the pause and
the running attempt. `retryable(error)` returning false stops at once (a wrong password does not get better in a
minute; default: every failure is retried); the thrown error keeps the last driver error as `cause`, so its `code`
tells a refused port from a failed login. The returned client has an `'error'` listener that logs a server-side break instead of
crashing the process.

### Building blocks

`refuseInvalidIndexes(client, log, schema?, ignore?)`, `refuseSkippedMigrations(client, log, migrationsFolder, journal,
{ allowOutOfOrder? })` (skipped on 0.45, out of order on 1.x),
`migrationFailure(error, lockTimeoutMs?)` (the readable error: Postgres message, detail, hint, the failed migration
and step kind, and for 55P03 whether a retry is safe and a query listing the open transactions of the migrated
database that may hold the lock, other than the session running it), `classifyStatementLock(statement)`.

### Errors, constants and types

Error messages are in English; match on classes and fields, not on the text.

| Class | When | Fields |
|---|---|---|
| `MigrationRunError` | every failure of `runMigrations`; the refusals of `planMigrations` and `detectSchemaDrift` | `outcome` (`MIGRATION_OUTCOME`: `refused`, `lock-wait-exceeded`, `failed`, `unknown`, `interrupted`, `connection-lost`), `reason` (`REFUSAL_REASON` of a refusal, or `null`), `applied` (steps of this run finished before the failure), `journalUpgraded`, `failedStep` (`tags`, `kind`, `failedTag`), `leftInvalidIndexes`, `lostConnection`, `cause` (the original failure: the `MigrationStepError` of a step, a driver error, the signal's reason) |
| `MigrationStepError` | the `cause` of a `MigrationRunError` when a step failed (transactional, non-transactional or batched) | `tags`, `kind` (`STEP_KIND`), `failedTag`, `leftInvalidIndexes`, `continues` (the next run continues after the recorded statements), `recordSql` (the last statement is applied but not recorded: the command that records it), `endsTransaction` (a file of the step has its own `COMMIT`), `cause` |
| `MultiSchemaMigrationError` | one or more schemas of `runMigrationsForSchemas` failed | `reports` (each failed schema's `error` is a `MigrationRunError`) |

The outcome is decided by the stage the run was in, not by the text: a refusal before the first step is `refused`
(nothing of the folder applied), the same check after a step is `failed` with the steps listed, a connection lost
while a step runs is `unknown` (that step may or may not have committed). `REFUSAL_REASON`: `options`, `folder`,
`invalid-index`, `skipped`, `out-of-order`, `journal-rows`, `partially-applied`, `lock-held-elsewhere`, `hook-transaction`, `phase`,
`snapshot`, `nothing-applied` (`folder` also covers a folder with no migrations and a 0.x journal with no entries:
"nothing to apply" from the wrong folder would read as success). The message is the text the run always gave; when
steps of the run were applied before a failure it starts with `Migration failed; applied by this run before it and
kept: …` instead of `Migrations not applied: …`.

Constants (deep-frozen): `MIGRATE_DEFAULTS`, `LOCK_KEY_HASH`, `MIGRATION_DIRECTIVE`, `MIGRATION_OUTCOME`,
`MIGRATION_PHASE`, `NO_TRANSACTION_MARKER`, `POSTGRES_ERROR_CODE`, `POSTGRES_LIMIT`, `REFUSAL_REASON`, `STEP_KIND`,
`TIMER_LIMIT`, `EXIT_CODE` (the CLI's exit codes). Types: `MigrateOptions`, `MigrationReport`, `StepReport`,
`StepKind`, `MigrationPhase`, `MigrationPlan`, `PlanOptions`, `StatementLock`, `SchemaDrift`, `DriftOptions`,
`MultiSchemaOptions`, `SchemaRunReport`, `InvalidIndex`, `LockKeyHash`, `MigrationOutcome`, `RefusalReason`,
`FailedStep`.

## Guarantees & limits

Guaranteed:

- at most one migrator per `lockKey` runs migrations at a time, on a direct connection or through a session-mode
  pooler (behind a transaction-mode pooler the outcome is undefined, see [Quick start](#quick-start));
- nothing is changed when the checked schemas have INVALID indexes (other than one being built right now, listed in
  `ignoreInvalidIndexes`, or an `ON ONLY` index of a migration that stopped halfway), a migration would be skipped (0.45) or applied out of
  order (1.x, without `allowOutOfOrder`), a migration stopped halfway and cannot be continued
  (`partially-applied`), the folder does not match the installed drizzle-orm, or the headers are invalid;
- a migration is recorded as applied only after its statements succeeded and no INVALID index was left behind, and a
  `CREATE INDEX … IF NOT EXISTS` that Postgres skipped found a valid index of the statement's definition;
- the lock and session settings are released on every exit path; the original failure is what you get.

Limits:

- the runner needs one session: no transaction-mode poolers (PgBouncer or Odyssey in transaction mode, Supavisor on
  its transaction port); RDS Proxy pins the session, so the lock should hold there (from the AWS documentation, not tested);
- `lock_timeout` limits the wait for each lock, not how long a lock is held once taken, and applies to each lock
  acquisition separately; `statementTimeoutMs` and `transactionPerMigration` are for that;
- the INVALID-index check before the run covers `schema`, `migrationsSchema`, the schemas the folder creates and
  `invalidIndexSchemas`, not the whole database. Any INVALID index there stops every deploy, hotfixes included,
  until it is rebuilt or listed in `ignoreInvalidIndexes`: one left by someone else's failed build in a shared schema
  too. The refusal explains 42P10 for a unique index and lost plans for a non-unique one;
- the INVALID-index check reads index builds from `pg_stat_progress_create_index`: a role without
  `pg_read_all_stats` does not see another role's build, so such an index is refused (the refusal names the
  sessions it could not see);
- a running drizzle migration is not cancelled by `signal` — close the connection to make the server roll it back;
- non-transactional and batched steps are not atomic: write them repeatable (the exception is a
  `-- drizzle:no-transaction` file with drizzle-orm 1.0.0-rc.7 and later, which continues where it stopped);
- drift detection compares DEFAULT presence (not expressions) and constraints by name; on drizzle-kit 1.x folders
  it reads snapshot version 10 (written by drizzle-kit 1.0.0-rc.6) only. drizzle-kit rc.7 moves the folder to format 11, and
  `drift` refuses such a folder, naming the version; `migrate` and `plan` do not read snapshots;
- drizzle-orm 1.x support is tested against 1.0.0-rc.6, a release candidate; rc.7 by its source only, until it is
  published;
- the package is young: public since November 2026, pre-1.0 (a minor release may break the API, see the
  changelog), one maintainer. Pin the version;
- `hashtext` keys are 32-bit: on a database shared by many applications prefer `lockKeyHash: 'int8'`;
- the CLI is tested on Linux and macOS, in a flat `node_modules` and in a pnpm install; Windows shells and signals and Yarn PnP are not
  tested. It still needs drizzle-orm and `pg`: the migrator is drizzle's.

## Failure behavior

Fails closed, before changing anything whenever possible: an unknown header directive, a non-digit parameter, an
empty lock key, invalid timing options, an INVALID index (except one being built right now, listed in
`ignoreInvalidIndexes`, or an `ON ONLY` index of a migration that stopped halfway), a migration that stopped halfway and
cannot be continued, a `CREATE INDEX … IF NOT EXISTS` skipped over a relation that is not the valid index it
describes, a skipped or out-of-order migration, a folder layout that
does not match the installed drizzle-orm (or both layouts, or neither), a migrations table row that matches no
folder migration, a lock held by another session, a hook that left a transaction — each is a refusal with the
reason, not a warning. Lock
classification that does not recognise a statement says "not classified" rather than "safe".

## Testing & development

```sh
pnpm install
pnpm test        # starts postgres:17 in docker, runs the suite in groups: against drizzle-orm 0.45, then 1.x
pnpm typecheck   # sources against both drizzle lines, and examples/
pnpm lint
pnpm build
pnpm test:consumers  # the packed package in throwaway CommonJS/ESM projects with drizzle-orm 0.45 and 1.0
sh repro/run.sh      # the deploy failures, before and after (repro/README.md)
```

`pnpm test` needs Docker (`scripts/with-postgres.sh`; with `PG_TEST_URL` set to a superuser URL no Docker is
started; `PG_TEST_IMAGE` selects another image). Jest runs through `jest-groups`: groups of at most 300 tests, at
most two workers, strictly one after another; skipped tests fail the run. `pnpm test` is two runs: `test:drizzle-0.45`
(`jest.config.js`, the root drizzle-orm 0.45) and `test:drizzle-1` (`jest.drizzle-1.config.js`, drizzle-orm 1.x
from the `test-deps/drizzle-1` workspace package, folders in the drizzle-kit 1.x layout). Specs of one line only are
`*.journal.*.spec.ts` (0.45) and `*.folders.*.spec.ts` (1.x). Every test uses its own database with synthetic
drizzle-kit-format migrations, and the 1.x run also uses a real drizzle-kit 1.0.0-rc.6 folder
(`test-fixtures/drizzle-kit-1`); the journal, non-transactional steps, the lock and cleanup are also checked under a
database owner role without superuser rights. The drift check's rebuild of drizzle-kit 1.x snapshots is compared,
entity by entity, with drizzle-kit 1.0.0-rc.6's own rebuild of a generated folder
(`test-fixtures/drizzle-kit-1/evolve`, written by `evolve.generate.mjs`). `test:consumers` installs the packed package
into projects with different module settings and runs a real migration and drift check through its entry point,
and the CLI through `npx --no-install pg-migrate`. The CLI specs (`src/cli/pg-migrate-cli.db.spec.ts`, both
lines) install the built `dist/` into a throwaway project and run it as a child process against Postgres, as a login
role whose password holds reserved URL characters: every run checks that the password appears in no output and no
report file, and every JSON document is validated against the shipped schema.

## Security

Report vulnerabilities privately, as described in [SECURITY.md](./SECURITY.md); please do not open a public issue for one.

## License

[MIT](LICENSE) © 2026 Hoshino Tatsuya

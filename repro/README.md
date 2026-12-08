# Reproduce it yourself

Each script here reproduces one deploy failure from the [main README](../README.md#deploy-failures-one-by-one):
first with drizzle-orm's own `migrate()` (BEFORE; drizzle-orm 0.45.4 and 1.0.0-rc.6), then with pg-migrate (AFTER),
against a throwaway
Postgres. Every script checks both sides and exits non-zero if either stops behaving as described, so the
`repro` job in CI turns red on a regression.

## Run

```sh
sh repro/run.sh
```

That is the one command. It needs Docker (with compose), Node.js 24 and pnpm (`corepack enable`), and:

1. builds pg-migrate from this checkout and packs it into `repro/.pack/` (installing the repository's dev
   dependencies first if they are missing);
2. installs it in `repro/` next to `drizzle-orm@0.45.4` and `drizzle-kit@0.31.11`, and in `repro/drizzle-1/` next to
   `drizzle-orm@1.0.0-rc.6` and `drizzle-kit@1.0.0-rc.6` (`npm ci` from each folder's `package-lock.json`, so every
   transitive dependency is pinned too; outside the library's workspace; pg-migrate uses whichever drizzle-orm line
   it finds, so each line has an install of its own);
3. starts PostgreSQL 17.11 from `compose.yml` (`postgres:17.11-alpine`, pinned by digest; data in tmpfs, a random
   local port), runs the five scripts one after another, and removes the container.

Another Postgres: `REPRO_PG_IMAGE=postgres:19-alpine sh repro/run.sh` (any image; the default stays the pinned
17.11). The first line of the output names the version the run actually got (`SHOW server_version`). All five
scripts behaved as documented on 17.11 and on 19.0 (`postgres:19-alpine`, 2026-12-08). The tmpfs is mounted on
`/var/lib/postgresql` with `PGDATA` inside it (checked on 17.11 and 19.0): the official images from 18 on refuse to
start with a mount on `/var/lib/postgresql/data`, and the images up to 17 declare that path a volume, which would
put the data on disk instead.

The scripts connect as the container's superuser. The case of a role without `pg_read_all_stats` (another role's
index build is invisible to it) is covered by the test suite, not here.

Each scenario uses its own fresh database. Nothing in `repro/` is part of the npm package.

## What each script shows

| Script | BEFORE | AFTER |
|---|---|---|
| `1-invalid-index.mjs` | A duplicate makes `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS` fail (23505) and leave an INVALID index; the retry of the same statement prints a NOTICE and succeeds without building anything. drizzle-orm's `migrate()` (0.45.4 and 1.0.0-rc.6) applies the next migration and returns success; afterwards `INSERT ... ON CONFLICT (email)` fails with 42P10 on every call and a plain duplicate insert is accepted. | `runMigrations` refuses before changing anything, and the message carries the fix: `REINDEX INDEX CONCURRENTLY "public"."users_email_key"`. |
| `2-two-migrators.mjs` | Two drizzle `migrate()` calls start the same deploy; the second starts while the first is inside a non-idempotent migration (`value + 1`). Both report success, the migration ran twice: counter 2, three rows in the migrations table for two migrations (on 1.0.0-rc.6, the migration's name twice). | Two `runMigrations` calls with the same `lockKey`: the second waits for the session advisory lock (and logs who holds it), then finds nothing to do. Counter 1. |
| `3-lock-queue.mjs` | A long transaction holds a read lock on `accounts`; the migration's `ALTER TABLE` waits for it, and three application `SELECT`s queue behind the `ALTER`. drizzle (0.45.4 and 1.0.0-rc.6) sets no `lock_timeout`: three seconds later all four are still waiting, and the application waits exactly as long as the long transaction lives. | `runMigrations` with `lockTimeoutMs: 1000`: the `ALTER` gives up with 55P03 after a second, the application queries finish while the long transaction is still open, the deploy fails loudly with nothing changed. |
| `4-out-of-order.mjs` | A migration from a branch merged after a newer one. drizzle-orm 0.45.4 skips it (its timestamp is older than the last applied), on every later 0.45 deploy too. drizzle-orm 1.0.0-rc.6 applies it after the newer one. Upgrading the 0.45 database to 1.0.0-rc.6 brings the skipped migration back: the first 1.x deploy applies it, out of order. None of them says anything. | `runMigrations` refuses on both lines and on the first 1.x deploy over the 0.45 database, naming the migration, with nothing changed (on 1.x `allowOutOfOrder: true` applies it with a log line). |
| `5-drizzle-kit-migrate.mjs` | Scripts 2 and 4 through the CLI, `drizzle-kit migrate` with a `drizzle.config.mjs`: drizzle-kit 0.31.11 (with drizzle-orm 0.45.4) and 1.0.0-rc.6 (with drizzle-orm 1.0.0-rc.6). Two CLI runs started together both exit 0 and apply the `value + 1` migration twice; a migration merged after a newer one is skipped (0.31.11) or applied after it (1.0.0-rc.6), exit 0, no warning. | — (the AFTER side is scripts 2 and 4: the CLI runs the same migrator as `migrate()`) |

`pg_sleep` in script 2 stands in for any migration that takes a moment (a backfill, an index build). The scripts
wait on server state (`pg_stat_activity`, `pg_locks`), not on timings; the one window that depends on timing is in
script 2, where replica B has to read the migrations table during the two seconds of replica A's `pg_sleep`. The
durations printed in script 3 are for reading, not checked.

## Expected output

The output of `sh repro/run.sh` on 2026-12-07 UTC, with pg-migrate 0.11.0 (pids, ports and durations differ from run to run):

```text
PostgreSQL 17.11 on 127.0.0.1:62490; drizzle-orm 0.45.4 and 1.0.0-rc.6, drizzle-kit 0.31.11 and 1.0.0-rc.6; pg-migrate 0.11.0 from this checkout

=== 1. A failed CREATE INDEX CONCURRENTLY leaves an INVALID index ===
  setup: 2 rows with a@example.com; CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS users_email_key ON users (email)
         -> 23505 could not create unique index "users_email_key"
         retried -> success, NOTICE: relation "users_email_key" already exists, skipping
         users_email_key valid: false, ready: false
  ok   setup (drizzle-orm 0.45.4 migrate()): the build failed, the retry succeeded without building, the index is INVALID
  BEFORE (drizzle-orm 0.45.4 migrate()): next deploy (0001_users_name) -> success, no warning
    then INSERT ... ON CONFLICT (email) DO NOTHING -> 42P10 there is no unique or exclusion constraint matching the ON CONFLICT specification
    then a plain duplicate INSERT is accepted: rows with a@example.com = 3
  ok   BEFORE (drizzle-orm 0.45.4 migrate()): deploy reported success over the INVALID unique index
  ok   setup (drizzle-orm 1.0.0-rc.6 migrate()): the build failed, the retry succeeded without building, the index is INVALID
  BEFORE (drizzle-orm 1.0.0-rc.6 migrate()): next deploy (20260101000100_users_name) -> success, no warning
    then INSERT ... ON CONFLICT (email) DO NOTHING -> 42P10 there is no unique or exclusion constraint matching the ON CONFLICT specification
    then a plain duplicate INSERT is accepted: rows with a@example.com = 3
  ok   BEFORE (drizzle-orm 1.0.0-rc.6 migrate()): deploy reported success over the INVALID unique index
  ok   setup (AFTER): the same INVALID index
  AFTER (pg-migrate runMigrations): next deploy -> refused
    "INVALID indexes in schema public: users_email_key (table users). …"
    fix command in the message: REINDEX INDEX CONCURRENTLY "public"."users_email_key"
    column users.name added: no (nothing changed)
  ok   AFTER: refused before any change, with the REINDEX command
  RESULT: reproduced; pg-migrate behaved as documented

=== 2. Two migrators at once ===
  BEFORE (drizzle-orm 0.45.4 migrate() twice): replica A success, replica B success
    counter after one deploy of "value + 1": 2; migrations table rows: 3 for 2 migrations
  ok   BEFORE: 0001 applied twice, both replicas reported success
  BEFORE (drizzle-orm 1.0.0-rc.6 migrate() twice): replica A success, replica B success
    counter: 2; migrations table rows: 3 for 2 migrations, 2 of them named 20260101000100_bump
  ok   BEFORE (1.0): 0001 applied twice, its name recorded twice, both replicas reported success
  AFTER (pg-migrate runMigrations twice, same lockKey): replica A success, replica B success
    counter: 1; migrations table rows: 2 for 2 migrations
    replica B log: waiting for migration lock "repro" (0 s): held by pid 176 (repro, active, since 2026-12-07 18:02:13.716656+00)
    replica B log: migrations applied
  ok   AFTER: replica B waited for the lock and applied nothing; 0001 ran once
  RESULT: reproduced; pg-migrate behaved as documented

=== 3. A migration behind a long transaction blocks every query queued behind it ===
  BEFORE (drizzle-orm 0.45.4 migrate(), no lock_timeout): the lock queue on accounts
    pid 198 holds   AccessShareLock     idle in transaction SELECT count(*) FROM accounts
    pid 199 waits   AccessExclusiveLock active              ALTER TABLE accounts ADD COLUMN note text
    pid 202 waits   AccessShareLock     active              SELECT count(*) FROM accounts
    pid 200 waits   AccessShareLock     active              SELECT count(*) FROM accounts
    pid 201 waits   AccessShareLock     active              SELECT count(*) FROM accounts
    3 s later: 4 sessions still waiting (the migration + 3 application queries)
    the long transaction ends -> migration success; application queries waited 3019-3019 ms
  ok   BEFORE (drizzle-orm 0.45.4 migrate()): the application waited as long as the long transaction lived
  BEFORE (drizzle-orm 1.0.0-rc.6 migrate(), no lock_timeout)
    3 s later: 4 sessions still waiting (the migration + 3 application queries)
    the long transaction ends -> migration success; application queries waited 3019-3019 ms
  ok   BEFORE (drizzle-orm 1.0.0-rc.6 migrate()): the application waited as long as the long transaction lived
  AFTER (pg-migrate runMigrations, lockTimeoutMs: 1000):
    migration -> 55P03 canceling statement due to lock timeout
    application queries finished after 962-962 ms, with the long transaction still open: true
  ok   AFTER: lock_timeout ended the wait, the queue drained, the deploy failed loudly with nothing changed
  RESULT: reproduced; pg-migrate behaved as documented

=== 4. A migration merged after a newer one ===
  BEFORE (drizzle-orm 0.45.4 migrate()): deploy with 0002_users_phone -> success, again -> success
    users.phone exists: false; migrations table rows: 2 of 3 -> skipped, silently, on every 0.45 deploy
  ok   BEFORE (0.45): the older migration was skipped without a word
  BEFORE (drizzle-orm 1.0.0-rc.6 migrate()): deploy with 20260102000000_users_phone -> success, no warning
    applied in this order: 20260101000000_users -> 20260103000000_orders -> 20260102000000_users_phone
  ok   BEFORE (1.0): applied after the newer migration without a word
  BEFORE (that database, first deploy after upgrading to drizzle-orm 1.0.0-rc.6): success, no warning; users.phone exists: true
    applied in this order: 20260101000000_users -> 20260103000000_orders -> 20260102000000_users_phone
  ok   BEFORE (upgrade): the skipped migration applied by the first 1.x deploy, out of order
  AFTER (pg-migrate with drizzle-orm 0.45.4): refused: "migrations 0002_users_phone (when 1767312000000) are older than the last applied one (1767398400000, 2026-01-03T00:00:00.000Z), and the journal "drizzle"."__drizzle_migrations" does not have them: …"
  ok   AFTER (0.45): refused, naming the migration
  AFTER (pg-migrate with drizzle-orm 1.0.0-rc.6): refused: "migrations 20260102000000_users_phone are older than the last applied one (20260103000000_orders), and the table "drizzle"."__drizzle_migrations" does not have them: …"
  ok   AFTER (1.0): refused, naming the migration
  AFTER (pg-migrate, first deploy with drizzle-orm 1.0.0-rc.6 over that database): refused: "migrations 20260102000000_users_phone are older than the last applied one (20260103000000_orders), and the table "drizzle"."__drizzle_migrations" does not have them: …"
  ok   AFTER (upgrade): refused, naming the migration
  RESULT: reproduced; pg-migrate behaved as documented

=== 5. Scenarios 2 and 4 through drizzle-kit migrate (the CLI) ===
  BEFORE (drizzle-kit 0.31.11 migrate, two runs at once): run A exit 0, run B exit 0 ("[✓] migrations applied successfully!")
    counter after one deploy of "value + 1": 2; migrations table rows: 3 for 2 migrations
  ok   BEFORE (drizzle-kit 0.31.11): 0001 applied twice, both runs exited 0
  BEFORE (drizzle-kit 1.0.0-rc.6 migrate, two runs at once): run A exit 0, run B exit 0 ("[✓] migrations applied successfully!")
    counter after one deploy of "value + 1": 2; migrations table rows: 3 for 2 migrations
  ok   BEFORE (drizzle-kit 1.0.0-rc.6): 0001 applied twice, both runs exited 0
  BEFORE (drizzle-kit 0.31.11 migrate): deploy with the late migration -> exit 0 ("[✓] migrations applied successfully!"), a warning in the output: false
    users.phone exists: false; migrations table rows: 2 of 3 -> skipped
  ok   BEFORE (drizzle-kit 0.31.11): the older migration skipped, exit 0, no warning
  BEFORE (drizzle-kit 1.0.0-rc.6 migrate): deploy with the late migration -> exit 0 ("[✓] migrations applied successfully!"), a warning in the output: false
    applied in this order: 20260101000000_users -> 20260103000000_orders -> 20260102000000_users_phone
  ok   BEFORE (drizzle-kit 1.0.0-rc.6): applied after the newer migration, exit 0, no warning
  RESULT: reproduced; pg-migrate behaved as documented

repro: all scripts behaved as documented
```

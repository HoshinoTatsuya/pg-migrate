# Reproduce it yourself

Each script here reproduces one deploy failure from the [main README](../README.md#deploy-failures-one-by-one)
twice: first with drizzle-orm's own `migrate()` (BEFORE), then with pg-migrate (AFTER), against a throwaway
Postgres. Every script checks both sides and exits non-zero if either stops behaving as described, so the
`repro` job in CI turns red on a regression.

## Run

```sh
sh repro/run.sh
```

That is the one command. It needs Docker (with compose), Node.js 24 and pnpm (`corepack enable`), and:

1. builds pg-migrate from this checkout and packs it into `repro/.pack/` (installing the repository's dev
   dependencies first if they are missing);
2. installs it in `repro/` next to `drizzle-orm@0.45.4` and in `repro/drizzle-1/` next to
   `drizzle-orm@1.0.0-rc.6` (pinned in `package.json`, with npm, outside the library's workspace and lockfile;
   pg-migrate uses whichever drizzle-orm line it finds, so each line has an install of its own);
3. starts `postgres:17-alpine` from `compose.yml` (data in tmpfs, a random local port), runs the four scripts
   one after another, and removes the container.

Each scenario uses its own fresh database. Nothing in `repro/` is part of the npm package.

## What each script shows

| Script | BEFORE | AFTER |
|---|---|---|
| `1-invalid-index.mjs` | A duplicate makes `CREATE UNIQUE INDEX CONCURRENTLY` fail and leave an INVALID index. drizzle-orm 0.45.4 `migrate()` applies the next migration and returns success; afterwards `INSERT ... ON CONFLICT (email)` fails with 42P10 on every call and a plain duplicate insert is accepted. | `runMigrations` refuses before changing anything, and the message carries the fix: `REINDEX INDEX CONCURRENTLY "public"."users_email_key"`. |
| `2-two-migrators.mjs` | Two drizzle `migrate()` calls start the same deploy; the second starts while the first is inside a non-idempotent migration (`value + 1`). Both report success, the migration ran twice: counter 2, three rows in the migrations table for two migrations. | Two `runMigrations` calls with the same `lockKey`: the second waits for the session advisory lock (and logs who holds it), then finds nothing to do. Counter 1. |
| `3-lock-queue.mjs` | A long transaction holds a read lock on `accounts`; the migration's `ALTER TABLE` waits for it, and three application `SELECT`s queue behind the `ALTER`. drizzle sets no `lock_timeout`: three seconds later all four are still waiting, and the application waits exactly as long as the long transaction lives. | `runMigrations` with `lockTimeoutMs: 1000`: the `ALTER` gives up with 55P03 after a second, the application queries finish while the long transaction is still open, the deploy fails loudly with nothing changed. |
| `4-out-of-order.mjs` | A migration from a branch merged after a newer one. drizzle-orm 0.45.4 skips it (its timestamp is older than the last applied), on every later deploy too. drizzle-orm 1.0.0-rc.6 applies it after the newer one. Neither says anything. | `runMigrations` refuses on both lines, naming the migration, with nothing changed (on 1.x `allowOutOfOrder: true` applies it with a log line). |

`pg_sleep` in script 2 stands in for any migration that takes a moment (a backfill, an index build); the scripts
wait on server state (`pg_stat_activity`, `pg_locks`), not on timings, so the outcome does not depend on the
machine. The durations printed in script 3 are for reading, not checked.

## Expected output

The output of `sh repro/run.sh` on 2026-12-07 (pids, ports and durations differ from run to run):

```text
postgres:17-alpine on 127.0.0.1:65042; drizzle-orm 0.45.4 and 1.0.0-rc.6; pg-migrate 0.9.0 from this checkout

=== 1. A failed CREATE INDEX CONCURRENTLY leaves an INVALID index ===
  setup: 2 rows with a@example.com; CREATE UNIQUE INDEX CONCURRENTLY users_email_key ON users (email)
         -> 23505 could not create unique index "users_email_key"; users_email_key valid: false
  ok   setup: the failed build left an INVALID index
  BEFORE (drizzle-orm 0.45.4 migrate()): next deploy (0001_users_name) -> success, no warning
    then INSERT ... ON CONFLICT (email) DO NOTHING -> 42P10 there is no unique or exclusion constraint matching the ON CONFLICT specification
    then a plain duplicate INSERT is accepted: rows with a@example.com = 3
  ok   BEFORE: deploy reported success over the INVALID unique index
  ok   setup (AFTER): the same INVALID index
  AFTER (pg-migrate runMigrations): next deploy -> refused
    "INVALID indexes in schema public: users_email_key (table users)."
    fix command in the message: REINDEX INDEX CONCURRENTLY "public"."users_email_key"
    column users.name added: no (nothing changed)
  ok   AFTER: refused before any change, with the REINDEX command
  RESULT: reproduced; pg-migrate behaved as documented

=== 2. Two migrators at once ===
  BEFORE (drizzle-orm 0.45.4 migrate() twice): replica A success, replica B success
    counter after one deploy of "value + 1": 2; migrations table rows: 3 for 2 migrations
  ok   BEFORE: 0001 applied twice, both replicas reported success
  AFTER (pg-migrate runMigrations twice, same lockKey): replica A success, replica B success
    counter: 1; migrations table rows: 2 for 2 migrations
    replica B log: waiting for migration lock "repro" (0 s): held by pid 133 (repro, active, since 2026-12-07 06:41:01.686975+00)
    replica B log: migrations applied
  ok   AFTER: replica B waited for the lock and applied nothing; 0001 ran once
  RESULT: reproduced; pg-migrate behaved as documented

=== 3. A migration behind a long transaction blocks every query queued behind it ===
  BEFORE (drizzle-orm 0.45.4 migrate(), no lock_timeout): the lock queue on accounts
    pid 155 holds   AccessShareLock     idle in transaction SELECT count(*) FROM accounts
    pid 156 waits   AccessExclusiveLock active              ALTER TABLE accounts ADD COLUMN note text
    pid 158 waits   AccessShareLock     active              SELECT count(*) FROM accounts
    pid 157 waits   AccessShareLock     active              SELECT count(*) FROM accounts
    pid 159 waits   AccessShareLock     active              SELECT count(*) FROM accounts
    3 s later: 4 sessions still waiting (the migration + 3 application queries)
    the long transaction ends -> migration success; application queries waited 3019-3019 ms
  ok   BEFORE: the application waited as long as the long transaction lived
  AFTER (pg-migrate runMigrations, lockTimeoutMs: 1000):
    migration -> 55P03 canceling statement due to lock timeout
    application queries finished after 956-956 ms, with the long transaction still open: true
  ok   AFTER: lock_timeout ended the wait, the queue drained, the deploy failed loudly with nothing changed
  RESULT: reproduced; pg-migrate behaved as documented

=== 4. A migration merged after a newer one ===
  BEFORE (drizzle-orm 0.45.4 migrate()): deploy with 0002_users_phone -> success, again -> success
    users.phone exists: false; migrations table rows: 2 of 3 -> skipped, silently and for good
  ok   BEFORE (0.45): the older migration was skipped without a word
  BEFORE (drizzle-orm 1.0.0-rc.6 migrate()): deploy with 20260102000000_users_phone -> success, no warning
    applied in this order: 20260101000000_users -> 20260103000000_orders -> 20260102000000_users_phone
  ok   BEFORE (1.0): applied after the newer migration without a word
  AFTER (pg-migrate with drizzle-orm 0.45.4): refused: "migrations 0002_users_phone (when 1767312000000) are older than the last applied one (1767398400000, 2026-01-03T00:00:00.000Z), and the journal "drizzle"."__drizzle_migrations" does not have them."
  ok   AFTER (0.45): refused, naming the migration
  AFTER (pg-migrate with drizzle-orm 1.0.0-rc.6): refused: "migrations 20260102000000_users_phone are older than the last applied one (20260103000000_orders), and the table "drizzle"."__drizzle_migrations" does not have them."
  ok   AFTER (1.0): refused, naming the migration
  RESULT: reproduced; pg-migrate behaved as documented

repro: all scripts behaved as documented
```

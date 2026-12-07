#!/usr/bin/env bash
# Consumer matrix: the built package (npm pack) is installed into throwaway projects with different module
# settings and both drizzle-orm lines, the way an application installs it, and in each one:
#
#  - tsc compiles a consumer that calls the public API, with an assertion that no export became `any`
#    (skipLibCheck hides errors in the package declarations, and an unresolvable import in them silently
#    becomes any) and a call with a wrong option type that must NOT compile;
#  - the entry point is loaded by the condition the project uses (require for CommonJS, import for ESM) and
#    migrates a fresh database for real: runMigrations, detectSchemaDrift (no drift), planMigrations
#    (nothing left). drizzle-orm 1.x is ESM-only: a CommonJS application loads it through the package with
#    Node's require() of ES modules, and only a real run shows that the line is recognised and the folder read.
#    The 1.x case runs the drizzle-kit 1.0.0-rc.6 folder with renames and a branch merge
#    (test-fixtures/drizzle-kit-1/evolve), so the drift check rebuilds its schema from the diffs.
#
# Also: the tarball holds only what the package ships (no repro/, test fixtures, sources or scripts).
#
# Run: pnpm run test:consumers (starts a throwaway Postgres through scripts/with-postgres.sh unless
# PG_TEST_URL is set). Directories come from mktemp and are removed at the end.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${PG_TEST_URL:-}" ]]; then
  echo "PG_TEST_URL is not set: run through scripts/with-postgres.sh (pnpm run test:consumers)" >&2
  exit 1
fi
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pg-migrate-consumers-XXXXXX")"
cleanup() {
  case "${WORK}" in
    "${TMPDIR:-/tmp}"/pg-migrate-consumers-*) rm -rf "${WORK}" ;;
  esac
}
trap cleanup EXIT

(cd "${ROOT}" && pnpm build >/dev/null && npm pack --silent --pack-destination "${WORK}" >/dev/null)
TARBALL="$(ls "${WORK}"/hoshinotatsuya-pg-migrate-*.tgz)"

failures=0
# The listing is read into a variable and matched without a pipe into grep -q: with pipefail, `tar -tzf | grep -q`
# fails when grep stops reading early and the writer gets SIGPIPE on a long listing (seen on Linux CI), which
# looked like a missing dist/index.js.
LISTING="$(tar -tzf "${TARBALL}")"
SHIPPED_EXTRA="$(printf '%s\n' "${LISTING}" | grep -E '^package/(repro|test-fixtures|test-deps|scripts|src|examples)/' || true)"
if [[ -n "${SHIPPED_EXTRA}" ]]; then
  echo "tarball: ships files that are not part of the package:"
  printf '%s\n' "${SHIPPED_EXTRA}" | sed -n '1,5p'
  failures=$((failures + 1))
elif [[ $'\n'"${LISTING}"$'\n' != *$'\npackage/dist/index.js\n'* ]]; then
  echo "tarball: no dist/index.js"
  failures=$((failures + 1))
else
  echo "tarball: $(printf '%s\n' "${LISTING}" | wc -l | tr -d ' ') files, dist and docs only"
fi

# A drizzle-kit 0.x folder with its snapshot, for the 0.45 cases.
FOLDER_045="${WORK}/folder-045"
mkdir -p "${FOLDER_045}/meta"
cat >"${FOLDER_045}/meta/_journal.json" <<'JSON'
{"version":"7","dialect":"postgresql","entries":[{"idx":0,"version":"7","when":1700000000000,"tag":"0000_init","breakpoints":true}]}
JSON
cat >"${FOLDER_045}/0000_init.sql" <<'SQL'
CREATE TABLE "items" ("id" serial PRIMARY KEY NOT NULL, "name" text NOT NULL);
--> statement-breakpoint
CREATE INDEX "items_name_idx" ON "items" ("name");
SQL
cat >"${FOLDER_045}/meta/0000_snapshot.json" <<'JSON'
{"id":"a","prevId":"00000000-0000-0000-0000-000000000000","version":"7","dialect":"postgresql",
 "tables":{"public.items":{"name":"items","schema":"","columns":{
   "id":{"name":"id","type":"serial","primaryKey":true,"notNull":true},
   "name":{"name":"name","type":"text","primaryKey":false,"notNull":true}},
  "indexes":{"items_name_idx":{"name":"items_name_idx","columns":[],"isUnique":false,"concurrently":false,"method":"btree","with":{}}},
  "foreignKeys":{},"compositePrimaryKeys":{},"uniqueConstraints":{},"policies":{},"checkConstraints":{},"isRLSEnabled":false}},
 "enums":{},"schemas":{},"sequences":{},"roles":{},"policies":{},"views":{},"_meta":{"columns":{},"schemas":{},"tables":{}}}
JSON
FOLDER_1="${ROOT}/test-fixtures/drizzle-kit-1/evolve"

CONSUMER_TS="import {
  detectSchemaDrift,
  type MigrationReport,
  planMigrations,
  runMigrations,
  type SchemaDrift,
} from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

type IsAny<T> = 0 extends 1 & T ? true : false;
type NotAny<T> = IsAny<T> extends true ? never : true;
export const typed: [
  NotAny<typeof runMigrations>, NotAny<typeof detectSchemaDrift>, NotAny<typeof planMigrations>,
  NotAny<MigrationReport>, NotAny<SchemaDrift>,
] = [true, true, true, true, true];

export const deploy = async (client: Client): Promise<[MigrationReport, SchemaDrift[]]> => [
  await runMigrations(client, { lockKey: 'billing', migrationsFolder: './drizzle', log: console.log }),
  await detectSchemaDrift(client, { migrationsFolder: './drizzle' }),
];
// A wrong option type must not compile: an any-typed API would accept it.
// @ts-expect-error lockKey is a string
export const wrong = (client: Client) => runMigrations(client, { lockKey: 1, migrationsFolder: '', log: console.log });
"

# The runtime check, CommonJS and ESM; the database is created and dropped by the check itself.
RUNTIME_BODY='
  const admin = new Client({ connectionString: process.env.PG_TEST_URL });
  await admin.connect();
  const db = `consumer_${process.env.CASE.replace(/[^a-z0-9]/g, "_")}`;
  await admin.query(`DROP DATABASE IF EXISTS ${db}`);
  await admin.query(`CREATE DATABASE ${db}`);
  const url = new URL(process.env.PG_TEST_URL);
  url.pathname = `/${db}`;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const folder = process.env.FOLDER;
    const report = await m.runMigrations(client, { lockKey: "consumer", migrationsFolder: folder, log: () => undefined });
    const drift = await m.detectSchemaDrift(client, { migrationsFolder: folder });
    const plan = await m.planMigrations(client, { migrationsFolder: folder });
    const applied = report.steps.flatMap((step) => step.tags).length;
    console.log(`applied ${applied}, drift ${drift.length}, pending ${plan.steps.length}`);
    if (applied !== Number(process.env.EXPECTED) || drift.length !== 0 || plan.steps.length !== 0) {
      console.error(JSON.stringify({ applied, drift, steps: plan.steps.length }));
      process.exitCode = 2;
    }
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE IF EXISTS ${db}`);
    await admin.end();
  }
'
RUNTIME_CJS="const m = require('@hoshinotatsuya/pg-migrate');
const { Client } = require('pg');
(async () => {${RUNTIME_BODY}})().catch((error) => { console.error(error); process.exit(1); });
"
RUNTIME_ESM="const m = await import('@hoshinotatsuya/pg-migrate');
const { Client } = (await import('pg')).default;
${RUNTIME_BODY}
"

run_case() {
  local label="$1" module="$2" resolution="$3" type="$4" drizzle="$5" typescript="${6:-6.0.3}"
  local dir="${WORK}/${label}"
  mkdir -p "${dir}/src"
  cat >"${dir}/package.json" <<JSON
{
  "name": "consumer-${label}",
  "private": true,
  "type": "${type}",
  "dependencies": {
    "@hoshinotatsuya/pg-migrate": "file:${TARBALL}",
    "drizzle-orm": "${drizzle}",
    "pg": "8.18.0"
  },
  "devDependencies": {
    "@types/node": "24.0.15",
    "@types/pg": "8.23.1",
    "typescript": "${typescript}"
  }
}
JSON
  local resolution_line=""
  if [[ -n "${resolution}" ]]; then
    resolution_line="\"moduleResolution\": \"${resolution}\","
  fi
  cat >"${dir}/tsconfig.json" <<JSON
{
  "compilerOptions": {
    "module": "${module}",
    ${resolution_line}
    "target": "ES2024",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "types": ["node"],
    "noEmit": true
  },
  "include": ["src"]
}
JSON
  printf '%s' "${CONSUMER_TS}" >"${dir}/src/consumer.ts"
  (cd "${dir}" && pnpm install --prefer-offline --silent >"${dir}/install.log" 2>&1) || {
    echo "${label}: install failed"; tail -5 "${dir}/install.log"; failures=$((failures + 1)); return
  }
  if (cd "${dir}" && node_modules/.bin/tsc -p tsconfig.json >"${dir}/tsc.log" 2>&1); then
    echo "${label}: tsc green"
  else
    echo "${label}: tsc RED"; head -5 "${dir}/tsc.log"; failures=$((failures + 1))
  fi
  local folder="${FOLDER_045}" expected=1 runtime="${RUNTIME_CJS}" file=check.cjs
  if [[ "${drizzle}" == 1.* ]]; then
    folder="${FOLDER_1}"
    expected="$(find "${FOLDER_1}" -mindepth 2 -maxdepth 2 -name migration.sql | wc -l | tr -d ' ')"
  fi
  if [[ "${type}" == "module" ]]; then
    runtime="${RUNTIME_ESM}"
    file=check.mjs
  fi
  printf '%s' "${runtime}" >"${dir}/${file}"
  if (cd "${dir}" && CASE="${label}" FOLDER="${folder}" EXPECTED="${expected}" node "${file}" >"${dir}/runtime.log" 2>&1); then
    echo "${label}: runtime green ($(tail -1 "${dir}/runtime.log"))"
  else
    echo "${label}: runtime RED"; tail -5 "${dir}/runtime.log"; failures=$((failures + 1))
  fi
}

# drizzle-orm 0.45: the lowest supported version and the latest of the line.
run_case commonjs-045-min commonjs "" commonjs 0.45.2
run_case commonjs-045 commonjs "" commonjs 0.45.4
run_case nodenext-esm-045 nodenext nodenext module 0.45.4
# drizzle-orm 1.0 (ESM-only): CommonJS projects load it through require(esm).
run_case commonjs-1 commonjs "" commonjs 1.0.0-rc.6
run_case node16-1 node16 node16 commonjs 1.0.0-rc.6
run_case nodenext-esm-1 nodenext nodenext module 1.0.0-rc.6
run_case bundler-esm-1 esnext bundler module 1.0.0-rc.6
run_case nodenext-esm-1-ts7 nodenext nodenext module 1.0.0-rc.6 7.0.2

if [[ "${failures}" -gt 0 ]]; then
  echo "consumer matrix: ${failures} red"
  exit 1
fi
echo "consumer matrix: all green"

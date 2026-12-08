#!/bin/sh
# Runs every reproduction: builds and packs the library from this checkout, installs it next to the pinned
# drizzle-orm and drizzle-kit versions inside repro/ only, starts a throwaway Postgres 17.11 (compose.yml, pinned
# by digest; REPRO_PG_IMAGE=<image> runs another server, the first line of the output names the version the run got)
# and runs the scripts one after another. Exits non-zero if any script does (a regression of either side).
# Needs: Docker with compose, Node.js 24, pnpm (corepack enable).
set -eu
REPRO="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "${REPRO}")"
PROJECT="pg-migrate-repro-$$"
COMPOSE="docker compose -p ${PROJECT} -f ${REPRO}/compose.yml"

node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error(`Node.js 24 or newer is required, found ${process.version}`); process.exit(1); }'

cd "${ROOT}"
if [ ! -x node_modules/.bin/tsc ]; then
  pnpm install --frozen-lockfile
fi
pnpm run build >/dev/null
mkdir -p "${REPRO}/.pack"
rm -f "${REPRO}"/.pack/*.tgz
npm pack --silent --pack-destination "${REPRO}/.pack" >/dev/null
mv "${REPRO}"/.pack/hoshinotatsuya-pg-migrate-*.tgz "${REPRO}/.pack/pg-migrate.tgz"
# npm, not pnpm: repro/ is a separate tiny project, outside the library's pnpm workspace and lockfile. Its own
# package-lock.json pins every transitive dependency (npm ci); peers nobody here needs (drizzle-kit 1.x lists a
# TypeScript parser) are left out. pg-migrate is the tarball packed above, added without touching the lockfile.
for dir in "${REPRO}" "${REPRO}/drizzle-1"; do
  (cd "${dir}" && npm ci --omit=peer --no-audit --no-fund --ignore-scripts --loglevel=error >/dev/null \
    && npm install --no-save --omit=peer --no-audit --no-fund --ignore-scripts --loglevel=error "${REPRO}/.pack/pg-migrate.tgz" >/dev/null)
done

cleanup() {
  ${COMPOSE} down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
if ! ${COMPOSE} up -d --wait >/dev/null 2>&1; then
  ${COMPOSE} logs
  exit 1
fi
PORT="$(${COMPOSE} port postgres 5432 | sed 's/.*://')"
export PG_URL="postgres://repro:repro@127.0.0.1:${PORT}/postgres"
psql_version() {
  ${COMPOSE} exec -T postgres psql -U repro -d postgres -tAc 'SHOW server_version' | sed 's/^/PostgreSQL /'
}
echo "$(psql_version) on 127.0.0.1:${PORT}; drizzle-orm 0.45.4 and 1.0.0-rc.6, drizzle-kit 0.31.11 and 1.0.0-rc.6; pg-migrate $(node -p "require('${ROOT}/package.json').version") from this checkout"

failed=0
for script in 1-invalid-index.mjs 2-two-migrators.mjs 3-lock-queue.mjs 4-out-of-order.mjs 5-drizzle-kit-migrate.mjs; do
  if ! node "${REPRO}/${script}"; then
    echo "  ${script}: FAILED"
    failed=$((failed + 1))
  fi
done
echo
if [ "${failed}" -gt 0 ]; then
  echo "repro: ${failed} script(s) failed"
  exit 1
fi
echo "repro: all scripts behaved as documented"

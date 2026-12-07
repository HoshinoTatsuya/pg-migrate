#!/bin/sh
# Runs every reproduction: builds and packs the library from this checkout, installs it next to the pinned
# drizzle-orm versions inside repro/ only, starts a throwaway postgres:17-alpine (compose.yml) and runs the
# scripts one after another. Exits non-zero if any script does (a regression of either side).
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
# npm, not pnpm: repro/ is a separate tiny project, outside the library's pnpm workspace and lockfile.
for dir in "${REPRO}" "${REPRO}/drizzle-1"; do
  (cd "${dir}" && rm -rf node_modules/@hoshinotatsuya && npm install --no-package-lock --no-audit --no-fund --ignore-scripts --loglevel=error >/dev/null)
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
echo "postgres:17-alpine on 127.0.0.1:${PORT}; drizzle-orm 0.45.4 and 1.0.0-rc.6; pg-migrate $(node -p "require('${ROOT}/package.json').version") from this checkout"

failed=0
for script in 1-invalid-index.mjs 2-two-migrators.mjs 3-lock-queue.mjs 4-out-of-order.mjs; do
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

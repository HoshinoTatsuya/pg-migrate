#!/usr/bin/env bash
# Part of src/cli-kit is shared VERBATIM by the packages that ship a command-line tool (pg-migrate, project-scope):
# the files named in src/cli-kit/shared-files.txt (the secret scrubbing, the connection-string checks, the atomic
# report file). This compares the list and every file in it with another repository's copy: a difference, a
# missing file or a missing list there fails. It does not skip when the other repository is absent ("not
# compared" must not read as "identical"); the CI job clones the other repository first and fails if it cannot.
#
# Run: scripts/check-cli-kit-copy.sh <path of the other repository>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OTHER="${1:?usage: scripts/check-cli-kit-copy.sh <path of the other repository>}"
LIST="src/cli-kit/shared-files.txt"
for side in "${ROOT}" "${OTHER}"; do
  if [[ ! -f "${side}/${LIST}" ]]; then
    echo "cli-kit copy: ${side}/${LIST} does not exist" >&2
    exit 1
  fi
done
files=()
while IFS= read -r line; do
  if [[ -n "${line}" && "${line}" != \#* ]]; then
    files+=("${line}")
  fi
done <"${ROOT}/${LIST}"
if [[ "${#files[@]}" -lt 6 ]]; then
  echo "cli-kit copy: only ${#files[@]} shared files listed, the comparison would prove nothing" >&2
  exit 1
fi
failed=0
for file in "${files[@]}"; do
  for side in "${ROOT}" "${OTHER}"; do
    if [[ ! -f "${side}/src/cli-kit/${file}" ]]; then
      echo "cli-kit copy: ${side}/src/cli-kit/${file} is listed but missing" >&2
      failed=1
    fi
  done
  if [[ -f "${ROOT}/src/cli-kit/${file}" && -f "${OTHER}/src/cli-kit/${file}" ]] &&
    ! cmp -s "${ROOT}/src/cli-kit/${file}" "${OTHER}/src/cli-kit/${file}"; then
    echo "cli-kit copy: src/cli-kit/${file} differs" >&2
    diff "${ROOT}/src/cli-kit/${file}" "${OTHER}/src/cli-kit/${file}" >&2 || true
    failed=1
  fi
done
if [[ "${failed}" -ne 0 ]]; then
  exit 1
fi
echo "cli-kit copy: ${#files[@]} shared files identical"

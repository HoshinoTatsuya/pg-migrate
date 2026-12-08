# cli-kit

The conventions of the command-line tools of this package family: exit codes, the connection from the
environment, secret scrubbing, error text, connect-error classification, atomic report files, log lines.

The files listed in `shared-files.txt` (the secret forms and the scrubber, the connection-string checks, the
atomic report file and their spec) are copied VERBATIM between the packages that ship a CLI:
`scripts/check-cli-kit-copy.sh <other repository>` (a CI job) fails on any difference. Change them in one
place, copy them, keep them identical. The rest of the folder is this package's own.

Rules for the code here: only `node:` built-ins, no import from outside this folder, one declaration per
file, English only.

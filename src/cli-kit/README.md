# cli-kit

The conventions shared by the command-line tools of this package family (exit codes, connection from the
environment, secret scrubbing, error text, connect-error classification, atomic report files, the Node.js
version gate, log lines). The folder imports nothing outside itself and no package, so the same files can
live in every repository that ships a CLI; an identity check across repositories keeps the copies equal.

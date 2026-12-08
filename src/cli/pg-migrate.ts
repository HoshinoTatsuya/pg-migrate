#!/usr/bin/env node
/**
 * The `pg-migrate` bin. The Node.js version gate comes first and requires nothing: this file uses only syntax
 * that old Node.js versions parse, so an old runtime gets exit 2 and a sentence instead of a syntax error from
 * a file further down.
 */
const major = Number(process.versions.node.split('.')[0]);
if (!(major >= 24)) {
  process.stderr.write(`pg-migrate: Node.js 24 or later is required (found ${process.versions.node})\n`);
  process.exitCode = 2;
} else {
  require('./pg-migrate-main').pgMigrateMain();
}

export {};

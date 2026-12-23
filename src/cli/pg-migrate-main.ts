import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { createScrubber } from '../cli-kit/create-scrubber';
import { ENV_NAME } from '../cli-kit/env-name.constant';
import { errorText } from '../cli-kit/error-text';
import { EXIT_CODE } from '../cli-kit/exit-code.constant';
import { secretForms } from '../cli-kit/secret-forms';
import { runPgMigrateCli } from './run-pg-migrate-cli';

/**
 * The process around the CLI core: real streams, signals, the process warning printer, the library loader.
 * A safety net turns anything that escaped into one scrubbed line and exit 1 (never a stack with the
 * environment in it).
 */
export function pgMigrateMain(): void {
  const argv = process.argv.slice(2);
  const named = parseArgs({
    args: argv,
    strict: false,
    allowPositionals: true,
    options: { 'url-env': { type: 'string' } },
  }).values['url-env'];
  const scrub = createScrubber(
    secretForms(
      process.env,
      ['DATABASE_URL', ...(typeof named === 'string' && ENV_NAME.test(named) ? [named] : [])],
      argv,
    ),
  );
  const crash = (error: unknown): void => {
    process.stderr.write(`pg-migrate: INTERNAL ERROR (exit 1): ${scrub(errorText(error, false))}\n`);
    process.exit(EXIT_CODE.internal);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  // A reader that closed the pipe (`| head -1`) must not stop a migration in the middle, nor change its exit code.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') {
        crash(error);
      }
    });
  }
  const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
    version: string;
  };
  void runPgMigrateCli(argv, {
    env: process.env,
    cwd: process.cwd(),
    ownDir: __dirname,
    toolVersion: manifest.version,
    nodeVersion: process.version,
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
    now: () => new Date(),
    onSignal: (handler) => {
      const listener = (signal: NodeJS.Signals): void => handler(signal);
      process.on('SIGINT', listener);
      process.on('SIGTERM', listener);
      return () => {
        process.off('SIGINT', listener);
        process.off('SIGTERM', listener);
      };
    },
    onWarning: (handler) => {
      // The default printer writes pg's multi-line sslmode warning (and would print it a second time next to
      // an added listener): one scrubbed line instead.
      const previous = process.listeners('warning');
      process.removeAllListeners('warning');
      process.on('warning', handler);
      return () => {
        process.off('warning', handler);
        for (const listener of previous) {
          process.on('warning', listener);
        }
      };
    },
    loadLibrary: () => require('../index'),
  }).then((code) => {
    process.exitCode = code;
  }, crash);
}

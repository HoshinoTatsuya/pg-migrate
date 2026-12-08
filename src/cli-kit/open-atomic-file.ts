import { randomBytes } from 'node:crypto';
import { closeSync, openSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { AtomicFile } from './atomic-file.type';
import { CliUsageError } from './cli-usage.error';

/**
 * Opens a temporary file next to `path` NOW, so an unwritable report path is a usage error (exit 2) before the
 * database is contacted, not a lost report after the work: a missing directory, no write permission, and a
 * path that is an existing directory (`rename` over it would fail only at the end). `write` fills the file and
 * renames it over the path: a reader never sees half a report, and `rename` replaces an existing file on Windows
 * too. The temporary name carries the pid and random bytes, and `wx` refuses an existing file there, so a planted
 * file or symlink is never followed.
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export function openAtomicFile(path: string, flag: string): AtomicFile {
  const target = resolve(path);
  if (statSync(target, { throwIfNoEntry: false })?.isDirectory() === true) {
    throw new CliUsageError(`${flag} ${target}: is a directory; name a file`);
  }
  const temporary = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
  );
  let descriptor: number;
  try {
    descriptor = openSync(temporary, 'wx');
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    throw new CliUsageError(
      `${flag} ${target}: cannot write there (${typeof code === 'string' ? code : 'error'})`,
    );
  }
  let open = true;
  const close = (): void => {
    if (open) {
      open = false;
      closeSync(descriptor);
    }
  };
  return {
    path: target,
    write: (content) => {
      try {
        writeSync(descriptor, content);
        close();
        renameSync(temporary, target);
      } finally {
        close();
        rmSync(temporary, { force: true });
      }
    },
    discard: () => {
      close();
      rmSync(temporary, { force: true });
    },
  };
}

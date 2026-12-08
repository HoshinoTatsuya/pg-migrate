import { closeSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { CliUsageError } from './cli-usage.error';
import type { ReportFile } from './report-file.type';

/**
 * Opens a temporary file next to the report path at once: an unwritable path is a usage error (exit 2) before
 * the database is contacted, not a lost report after a deploy. `write` fills it and renames it over the path:
 * a reader never sees half a report, and `rename` replaces an existing file on Windows too.
 */
export function openReportFile(flag: string, path: string, cwd: string): ReportFile {
  const target = resolve(cwd, path);
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
  let fd: number;
  try {
    fd = openSync(temporary, 'w');
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new CliUsageError(
      `${flag} ${target}: cannot write there (${typeof code === 'string' ? code : 'error'})`,
    );
  }
  let open = true;
  const close = (): void => {
    if (open) {
      open = false;
      closeSync(fd);
    }
  };
  return {
    path: target,
    write: (text) => {
      writeSync(fd, text);
      close();
      renameSync(temporary, target);
    },
    discard: () => {
      close();
      rmSync(temporary, { force: true });
    },
  };
}

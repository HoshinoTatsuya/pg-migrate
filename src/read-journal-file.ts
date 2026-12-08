import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';
import type { JournalFile } from './types/journal-file.type';

/** The drizzle-kit journal of a migrations folder; without entries or of the wrong shape, a refusal with the path. */
export function readJournalFile(migrationsFolder: string): JournalFile {
  const path = join(migrationsFolder, 'meta', '_journal.json');
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<JournalFile>;
  if (!Array.isArray(parsed.entries)) {
    throw new RefusalError(REFUSAL_REASON.folder, `${path}: no entries array`);
  }
  return parsed as JournalFile;
}

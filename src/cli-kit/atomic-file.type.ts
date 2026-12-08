/**
 * A report file opened before the work (`openAtomicFile`): written whole at the end, or not at all.
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export interface AtomicFile {
  /** The absolute path the report ends up at. */
  readonly path: string;
  /** Writes the content to the temporary file and renames it over `path`; throws if that fails. */
  write(content: string): void;
  /** Removes the temporary file without writing `path`. */
  discard(): void;
}

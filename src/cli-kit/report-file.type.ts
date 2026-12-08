/** A report file opened before the run (so an unwritable path is a usage error before connecting). */
export interface ReportFile {
  /** The absolute path the report ends up at. */
  readonly path: string;
  /** Writes the text and renames the temporary file over the path (atomic, Windows included). */
  write(text: string): void;
  /** Removes the temporary file without writing (nothing to report). */
  discard(): void;
}

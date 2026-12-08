import type * as Library from '../index';

/** What the `pg-migrate` CLI core needs from the process: the bin passes the real one, a test its own. */
export interface PgMigrateCliIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  /** The directory of the CLI file: drizzle-orm and pg are resolved from here, as the library resolves them. */
  readonly ownDir: string;
  readonly toolVersion: string;
  readonly nodeVersion: string;
  stdout(text: string): void;
  stderr(text: string): void;
  now(): Date;
  /** Subscribes to SIGINT/SIGTERM; returns the unsubscribe. */
  onSignal(handler: (signal: string) => void): () => void;
  /** Replaces the process warning printer (pg's multi-line sslmode warning) with one scrubbed line. */
  onWarning(handler: (warning: Error) => void): () => void;
  /** Loads the library: only after the drizzle-orm check, since loading it loads drizzle-orm. */
  loadLibrary(): typeof Library;
}

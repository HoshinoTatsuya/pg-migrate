import type { ConnectionDisplay } from './connection-display.type';

/** A connection read from the environment: the driver config, what may be printed, what must not. */
export interface CliConnection {
  /** node-postgres `ClientConfig`: `connectionString` (URL mode) and `application_name`. */
  readonly config: { readonly connectionString?: string; readonly application_name: string };
  readonly display: ConnectionDisplay;
}

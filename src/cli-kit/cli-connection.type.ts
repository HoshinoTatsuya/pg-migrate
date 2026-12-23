/** A connection read from the environment: the driver config and where it came from. */
export interface CliConnection {
  /** node-postgres `ClientConfig`: `connectionString` (URL mode) and `application_name`. */
  readonly config: { readonly connectionString?: string; readonly application_name: string };
  /** The environment variable the URL came from, or `pg-env`. */
  readonly source: string;
}

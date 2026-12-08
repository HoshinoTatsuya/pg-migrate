/** What a report says about the connection: never the URL, never a password. */
export interface ConnectionDisplay {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  /** The environment variable the URL came from, or `pg-env`. */
  readonly source: string;
}

/** The drizzle-orm the CLI runs with: its version, line and whether the project or pg-migrate's install provided it. */
export interface DrizzleChoice {
  readonly version: string;
  readonly line: '0.45' | '1';
  readonly from: 'project' | 'pg-migrate';
  readonly path: string;
}

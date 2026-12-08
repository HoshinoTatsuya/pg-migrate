/** How a failure ends the CLI run: exit code, the report's `outcome` and `changed`, the stderr heading. */
export interface CliVerdict {
  readonly exitCode: number;
  readonly outcome: string;
  readonly changed: boolean | null;
  readonly heading: string;
}

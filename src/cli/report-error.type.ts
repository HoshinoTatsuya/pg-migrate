/** The `error` object of a JSON report. */
export interface ReportError {
  readonly code: string;
  readonly reason: string | null;
  readonly message: string;
  readonly sqlState: string | null;
  readonly detail: string | null;
  readonly hint: string | null;
}

import type { CONNECT_ERROR_REASON } from './connect-error-reason.constant';

/** A classified connect failure: its reason, whether to retry, what to check. */
export interface ConnectErrorClass {
  readonly reason: (typeof CONNECT_ERROR_REASON)[keyof typeof CONNECT_ERROR_REASON];
  readonly retryable: boolean;
  readonly hint: string | null;
}

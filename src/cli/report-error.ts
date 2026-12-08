import type { ReportError } from './report-error.type';

/**
 * The `error` of a report: the outcome family, the reason, the message as the operator reads it, and the
 * SQLSTATE, detail and hint of the deepest driver error of the chain (by fields, never `inspect`).
 */
export function reportError(
  code: string,
  reason: string | null,
  message: string,
  error: unknown,
  hint: string | null = null,
): ReportError {
  let sqlState: string | null = null;
  let detail: string | null = null;
  let serverHint: string | null = null;
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth += 1) {
    const item = current as { code?: unknown; detail?: unknown; hint?: unknown; cause?: unknown };
    if (typeof item.code === 'string' && /^[0-9A-Z]{5}$/.test(item.code)) {
      sqlState = item.code;
      detail = typeof item.detail === 'string' && item.detail !== '' ? item.detail : null;
      serverHint = typeof item.hint === 'string' && item.hint !== '' ? item.hint : null;
    }
    current = item.cause;
  }
  return { code, reason, message, sqlState, detail, hint: hint ?? serverHint };
}

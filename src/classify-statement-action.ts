import { STATEMENT_LOCK_RULES } from './constants/statement-lock-rules.constant';
import type { StatementLock } from './types/statement-lock.type';

/** One action: the first matching rule. */
export function classifyStatementAction(text: string): StatementLock {
  for (const [pattern, lock] of STATEMENT_LOCK_RULES) {
    if (pattern.test(text)) {
      return lock;
    }
  }
  return {
    mode: undefined,
    blocksWrites: false,
    blocksReads: false,
    note: 'not classified — check by hand',
  };
}

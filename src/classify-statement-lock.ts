import { alterTableActions } from './alter-table-actions';
import { classifyStatementAction } from './classify-statement-action';
import { LOCK_MODE_STRENGTH } from './constants/lock-mode-strength.constant';
import { sqlWithoutLiterals } from './sql-without-literals';
import type { StatementLock } from './types/statement-lock.type';

/**
 * Lock of a migration statement by the `STATEMENT_LOCK_RULES`; comments,
 * directives and string contents do not count. A compound `ALTER TABLE t a, b`: each action
 * separately, the result is the strongest mode, "blocks" if at least one
 * blocks, the notes of all of them: otherwise `… VALIDATE CONSTRAINT c, ADD COLUMN x` would look
 * like a check that does not stop writes, although ADD COLUMN takes ACCESS EXCLUSIVE.
 */
export function classifyStatementLock(statement: string): StatementLock {
  // Without comments AND strings: `DEFAULT 'VALIDATE CONSTRAINT x'` is data, not
  // an action (previously such a string made ADD COLUMN "a check that does not stop writes").
  const text = sqlWithoutLiterals(statement).trim();
  const locks = alterTableActions(text).map(classifyStatementAction);
  const [first] = locks;
  if (locks.length === 1 && first !== undefined) {
    return first;
  }
  if (locks.some((lock) => lock.mode === undefined)) {
    return {
      mode: undefined,
      blocksWrites: false,
      blocksReads: false,
      note: 'not classified — check by hand',
    };
  }
  const strength = (lock: StatementLock): number => LOCK_MODE_STRENGTH.indexOf(lock.mode as string);
  const strongest = locks.reduce((best, lock) => (strength(lock) > strength(best) ? lock : best));
  return Object.freeze({
    mode: strongest.mode,
    blocksWrites: locks.some((lock) => lock.blocksWrites),
    blocksReads: locks.some((lock) => lock.blocksReads),
    note: [...new Set(locks.map((lock) => lock.note))].join('; '),
  });
}

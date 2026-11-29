import type { StatementLock } from './types/statement-lock.type';

/** A statement lock description, frozen: the rules are shared by the whole process. */
export function statementLock(
  mode: string,
  blocksWrites: boolean,
  blocksReads: boolean,
  note: string,
): StatementLock {
  return Object.freeze({ mode, blocksWrites, blocksReads, note });
}

import type { JournalRow } from './journal-row.type';

/** The migrations table as it is: absent, in the 0.45 shape (no `name`) or in the 1.x shape. */
export interface JournalRows {
  readonly qualified: string;
  readonly state: 'missing' | 'legacy' | 'named';
  /** In `id` order. */
  readonly rows: readonly JournalRow[];
}

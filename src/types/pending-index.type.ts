import type { IndexReference } from './index-reference.type';

/** The migration that creates the index. */
export interface PendingIndex {
  readonly tag: string;
  /** Built outside a transaction: what the statements before it have done stays when it fails. */
  readonly concurrently: boolean;
  /** The valid indexes the statements before it create, also without `IF NOT EXISTS`: the next run fails on them too. */
  readonly alsoExist: readonly IndexReference[];
}

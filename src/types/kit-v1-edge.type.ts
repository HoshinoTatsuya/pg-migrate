import type { KitV1Row } from './kit-v1-row.type';

/**
 * A reference of one drizzle-kit 1.x entity to another: when the referenced entity's identity changes
 * (a rename), the referring entity's fields move with it. `scalars` pairs the referenced entity's identity
 * field with the referring field (`['name', 'table']`: a column's `table` is its table's `name`); `list`
 * is a list of names in the referring entity (the columns of an index or a constraint).
 */
export interface KitV1Edge {
  readonly to: string;
  readonly scalars: ReadonlyArray<readonly [target: string, source: string]>;
  readonly list?: {
    readonly target: string;
    readonly field: string;
    /** For a list of objects: the field that holds the name. */
    readonly pick?: string;
    /** For a list of objects: elements with this field set are skipped (index expressions). */
    readonly skipWhen?: string;
  };
  readonly when?: (row: KitV1Row) => boolean;
}

import type { KitV1Row } from './kit-v1-row.type';

/**
 * One change of a drizzle-kit 1.x `diff` snapshot against its parent. `key` is `<entityType>\0<identity>`,
 * the identity being the JSON array of the entity's identity fields (`["public","users","email"]` for a column).
 * `rename` and `alter` set fields of an existing entity; a rename that changes the identity moves the
 * entities that refer to it (columns of a renamed table, an index over a renamed column).
 */
export type KitV1Delta =
  | { readonly op: 'create'; readonly row: KitV1Row }
  | { readonly op: 'drop'; readonly key: string }
  | {
      readonly op: 'alter' | 'rename';
      readonly key: string;
      readonly set: Readonly<Record<string, unknown>>;
    };

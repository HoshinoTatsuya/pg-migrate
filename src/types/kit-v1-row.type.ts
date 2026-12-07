/**
 * One entity of a drizzle-kit 1.x snapshot (`ddl` of the base snapshot, `row` of a `create` delta): a table,
 * column, index, constraint, enum, schema and so on, told apart by `entityType`. Fields other than those the
 * drift check reads are kept as they are, so that renames relocate them exactly as drizzle-kit does.
 */
export type KitV1Row = { entityType: string } & Record<string, unknown>;

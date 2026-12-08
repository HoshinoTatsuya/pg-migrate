import { isDeepStrictEqual } from 'node:util';

import { KIT_V1_DDL } from './constants/kit-v1-ddl.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';
import type { KitV1Delta } from './types/kit-v1-delta.type';
import type { KitV1Edge } from './types/kit-v1-edge.type';
import type { KitV1Row } from './types/kit-v1-row.type';

/**
 * The schema of a drizzle-kit 1.x migration, rebuilt the way drizzle-kit 1.0.0-rc.6 rebuilds it
 * (`src/dialects/postgres/reconstruct.ts` and the store in `src/dialects/dialect.ts`): the base snapshot's
 * entities, then each later snapshot's deltas in order.
 *
 *  - `create` adds an entity; the same key with the same values again is a no-op (two merged branches can
 *    create the same thing), with other values a refusal;
 *  - `drop` removes exactly the entity named (drizzle-kit writes a drop for every dependent entity itself);
 *  - `alter` / `rename` set fields of the entity named; when that changes its identity, every entity that
 *    refers to it moves with it (the columns, indexes and constraints of a renamed table, an index or foreign
 *    key over a renamed column, the columns of a renamed enum), and further down the chain. A move that
 *    makes two entities share a key is a refusal, with nothing changed.
 *
 * Anything this model cannot place (an unknown entity type, a delta naming an entity that does not exist)
 * throws: a partial reconstruction would make the drift check report drift that is not there, or miss
 * drift that is.
 */
export class KitV1State {
  private readonly store = new Map<string, Map<string, KitV1Row>>(
    Object.keys(KIT_V1_DDL.identity).map((type) => [type, new Map<string, KitV1Row>()]),
  );

  constructor(rows: readonly KitV1Row[]) {
    for (const row of rows) {
      const key = KitV1State.keyOf(row);
      if (this.bucket(row.entityType).has(key)) {
        throw new RefusalError(
          REFUSAL_REASON.snapshot,
          `the base snapshot has ${row.entityType} ${key} twice`,
        );
      }
      this.bucket(row.entityType).set(key, structuredClone(row));
    }
  }

  /** The identity of an entity: the JSON array of its identity fields, as drizzle-kit writes it in keys. */
  static keyOf(row: KitV1Row): string {
    const fields = KIT_V1_DDL.identity[row.entityType];
    if (fields === undefined) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `entity type "${row.entityType}" is not one drizzle-kit 1.0 knows; the snapshot is from a newer drizzle-kit`,
      );
    }
    return JSON.stringify(fields.map((field) => row[field] ?? null));
  }

  rows(): KitV1Row[] {
    return [...this.store.values()].flatMap((bucket) => [...bucket.values()]);
  }

  apply(deltas: readonly KitV1Delta[]): void {
    for (const delta of deltas) {
      if (delta.op === 'create') {
        this.create(delta.row);
      } else if (delta.op === 'drop') {
        const [type, key] = this.find(delta.key);
        this.bucket(type).delete(key);
      } else {
        this.update(delta.key, delta.set);
      }
    }
  }

  private create(row: KitV1Row): void {
    const key = KitV1State.keyOf(row);
    const stored = this.bucket(row.entityType).get(key);
    if (stored === undefined) {
      this.bucket(row.entityType).set(key, structuredClone(row));
      return;
    }
    if (!Object.keys(stored).every((field) => isDeepStrictEqual(stored[field], row[field] ?? null))) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `a create delta adds ${row.entityType} ${key}, and another one with other values has this key`,
      );
    }
  }

  private update(qualified: string, set: Readonly<Record<string, unknown>>): void {
    const [type, key] = this.find(qualified);
    const row = this.bucket(type).get(key) as KitV1Row;
    const next: KitV1Row = { ...row };
    for (const [field, value] of Object.entries(set)) {
      if (field in row) {
        next[field] = structuredClone(value);
      }
    }
    if (KitV1State.keyOf(next) === key) {
      this.bucket(type).set(key, next);
      return;
    }
    const before = this.rows().map((item) => ({ ...item }));
    // Who refers to what, by the identities BEFORE the move (drizzle-kit builds this index the same way).
    const referrers = new Map<string, Array<{ row: KitV1Row; edge: KitV1Edge }>>();
    for (const item of this.rows()) {
      for (const edge of KIT_V1_DDL.edges[item.entityType] ?? []) {
        for (const target of KitV1State.targets(item, edge)) {
          const list = referrers.get(target) ?? [];
          list.push({ row: item, edge });
          referrers.set(target, list);
        }
      }
    }
    const queue = [{ type, oldKey: key, oldRow: { ...row }, newRow: row }];
    Object.assign(row, next);
    const visited = new Set([`${type}\0${key}`]);
    for (let index = 0; index < queue.length; index += 1) {
      const moved = queue[index] as (typeof queue)[number];
      for (const { row: dependent, edge } of referrers.get(`${moved.type}\0${moved.oldKey}`) ?? []) {
        const patch = KitV1State.relocate(dependent, edge, moved.oldRow, moved.newRow);
        if (patch === undefined) {
          continue;
        }
        const dependentOld = { ...dependent };
        const dependentOldKey = KitV1State.keyOf(dependentOld);
        Object.assign(dependent, patch);
        const marker = `${dependent.entityType}\0${dependentOldKey}`;
        if (KitV1State.keyOf(dependent) !== dependentOldKey && !visited.has(marker)) {
          visited.add(marker);
          queue.push({
            type: dependent.entityType,
            oldKey: dependentOldKey,
            oldRow: dependentOld,
            newRow: dependent,
          });
        }
      }
    }
    const rows = this.rows();
    const keys = new Set(rows.map((item) => `${item.entityType}\0${KitV1State.keyOf(item)}`));
    for (const bucket of this.store.values()) {
      bucket.clear();
    }
    const restore = keys.size !== rows.length;
    for (const item of restore ? before : rows) {
      this.bucket(item.entityType).set(KitV1State.keyOf(item), item);
    }
    if (restore) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `a rename moves ${type} ${key} onto a key that another ${type} already has`,
      );
    }
  }

  private find(qualified: string): [string, string] {
    const separator = qualified.indexOf('\0');
    const type = qualified.slice(0, separator);
    const key = qualified.slice(separator + 1);
    if (separator < 0 || !this.bucket(type).has(key)) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `a delta names ${qualified.replace('\0', ' ')}, which does not exist at that point`,
      );
    }
    return [type, key];
  }

  private bucket(type: string): Map<string, KitV1Row> {
    const bucket = this.store.get(type);
    if (bucket === undefined) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `entity type "${type}" is not one drizzle-kit 1.0 knows; the snapshot is from a newer drizzle-kit`,
      );
    }
    return bucket;
  }

  /** The keys (`<type>\0<identity>`) of the entities a row refers to through one edge. */
  private static targets(row: KitV1Row, edge: KitV1Edge): string[] {
    if (edge.when !== undefined && !edge.when(row)) {
      return [];
    }
    const target: KitV1Row = { entityType: edge.to };
    for (const [targetField, sourceField] of edge.scalars) {
      target[targetField] = row[sourceField];
    }
    if (edge.list === undefined) {
      return [`${edge.to}\0${KitV1State.keyOf(target)}`];
    }
    const elements = row[edge.list.field];
    if (!Array.isArray(elements)) {
      return [];
    }
    const out: string[] = [];
    for (const element of elements as unknown[]) {
      const name = KitV1State.listName(element, edge);
      if (typeof name === 'string') {
        out.push(`${edge.to}\0${KitV1State.keyOf({ ...target, [edge.list.target]: name })}`);
      }
    }
    return out;
  }

  /** The fields of a referring row after the entity it refers to moved from `from` to `to`; undefined: unaffected. */
  private static relocate(
    row: KitV1Row,
    edge: KitV1Edge,
    from: KitV1Row,
    to: KitV1Row,
  ): Record<string, unknown> | undefined {
    if (edge.when !== undefined && !edge.when(row)) {
      return undefined;
    }
    for (const [targetField, sourceField] of edge.scalars) {
      if (!isDeepStrictEqual(row[sourceField], from[targetField])) {
        return undefined;
      }
    }
    const patch: Record<string, unknown> = {};
    for (const [targetField, sourceField] of edge.scalars) {
      patch[sourceField] = to[targetField];
    }
    const list = edge.list;
    if (list === undefined) {
      return patch;
    }
    const elements = row[list.field];
    if (!Array.isArray(elements)) {
      return undefined;
    }
    let changed = false;
    patch[list.field] = (elements as unknown[]).map((element) => {
      if (!isDeepStrictEqual(KitV1State.listName(element, edge, true), from[list.target])) {
        return element;
      }
      changed = true;
      return list.pick === undefined
        ? to[list.target]
        : { ...(element as object), [list.pick]: to[list.target] };
    });
    return changed ? patch : undefined;
  }

  /** The name an element of a list edge refers to; `skipped` elements (index expressions) refer to nothing. */
  private static listName(element: unknown, edge: KitV1Edge, raw = false): unknown {
    const list = edge.list;
    if (list === undefined) {
      return undefined;
    }
    if (list.pick === undefined) {
      return element;
    }
    const record = (element ?? {}) as Record<string, unknown>;
    if (list.skipWhen !== undefined && record[list.skipWhen]) {
      return raw ? Symbol('skipped') : undefined;
    }
    return record[list.pick];
  }
}

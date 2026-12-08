import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { KitV1State } from './kit-v1-state';
import { RefusalError } from './refusal.error';
import type { KitV1Snapshot } from './types/kit-v1-snapshot.type';

/**
 * The schema after the given migrations (`leaves`: the latest applied ones, none of them an ancestor of
 * another), rebuilt from the base snapshot and the deltas, in the same order as drizzle-kit 1.0.0-rc.6
 * (`reconstruct` / `startingState` in `src/dialects/postgres/reconstruct.ts`):
 *
 *  - one leaf: walk the first parents back to the base, then apply the diffs forward; at a merge (several
 *    `prevIds`) first apply the diffs that only the other parents' history has, in folder order;
 *  - several leaves (branches applied without a merge migration yet): the first leaf as above, then the
 *    other leaves' own history the same way a merge would.
 *
 * `snapshots` is in folder order. Leaves are in the order drizzle-kit lists them (latest folder first).
 */
export function reconstructKitV1State(
  snapshots: ReadonlyMap<string, KitV1Snapshot>,
  leaves: readonly string[],
): KitV1State {
  /** drizzle-kit's id for "no parent" in `prevIds`. */
  const ORIGIN = '00000000-0000-0000-0000-000000000000';
  const apply = (state: KitV1State, snapshot: KitV1Snapshot): void => {
    try {
      state.apply(snapshot.deltas);
    } catch (error) {
      throw new RefusalError(
        REFUSAL_REASON.snapshot,
        `snapshot of ${snapshot.folder}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const lookup = (id: string): KitV1Snapshot => {
    const snapshot = snapshots.get(id);
    if (snapshot === undefined) {
      throw new RefusalError(REFUSAL_REASON.snapshot, `snapshot ${id} is not in the migrations folder`);
    }
    return snapshot;
  };
  const historyOf = (ids: readonly string[], known: ReadonlySet<string> = new Set()): Set<string> => {
    const found = new Set<string>();
    const stack = [...ids];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (id === ORIGIN || found.has(id) || known.has(id)) {
        continue;
      }
      found.add(id);
      stack.push(...lookup(id).prevIds);
    }
    return found;
  };
  const applyOtherParents = (state: KitV1State, prevIds: readonly string[]): void => {
    const [first, ...others] = prevIds;
    const rest = historyOf(others, historyOf(first === undefined ? [] : [first]));
    for (const [id, snapshot] of snapshots) {
      if (rest.has(id) && snapshot.type === 'diff') {
        apply(state, snapshot);
      }
    }
  };
  const reconstruct = (id: string): KitV1State => {
    const diffs: KitV1Snapshot[] = [];
    let snapshot = lookup(id);
    while (snapshot.type === 'diff') {
      diffs.push(snapshot);
      snapshot = lookup(snapshot.prevIds[0] ?? ORIGIN);
    }
    const state = new KitV1State(snapshot.ddl);
    for (const diff of diffs.reverse()) {
      if (diff.prevIds.length > 1) {
        applyOtherParents(state, diff.prevIds);
      }
      apply(state, diff);
    }
    return state;
  };
  const [first] = leaves;
  if (first === undefined) {
    return new KitV1State([]);
  }
  const state = reconstruct(first);
  if (leaves.length > 1) {
    applyOtherParents(state, leaves);
  }
  return state;
}

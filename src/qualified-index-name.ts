import type { InvalidIndex } from './types/invalid-index.type';

/** `schema.index`, unquoted: the form of `ignoreInvalidIndexes` entries and of the names in messages. */
export const qualifiedIndexName = (index: Pick<InvalidIndex, 'schema' | 'index'>): string =>
  `${index.schema}.${index.index}`;

import { deepFreeze } from '../deep-freeze';
import type { KitV1Edge } from '../types/kit-v1-edge.type';

/**
 * The entity model of drizzle-kit 1.x postgres snapshots (version 10), as drizzle-kit 1.0.0-rc.6 defines it
 * (`src/dialects/postgres/ddl.ts`): which fields identify an entity of each type, and which entities refer to
 * which, so that a rename moves the referring ones. Types in drizzle-kit's order: the order in which
 * drizzle-kit visits them when it relocates entities after a rename.
 *
 * A snapshot with an entity type that is not listed here comes from a newer drizzle-kit and is refused:
 * its renames could move entities this model does not know about.
 */
export const KIT_V1_DDL: {
  readonly identity: Readonly<Record<string, readonly string[]>>;
  readonly edges: Readonly<Record<string, readonly KitV1Edge[]>>;
} = {
  identity: {
    schemas: ['name'],
    tables: ['schema', 'name'],
    enums: ['schema', 'name'],
    columns: ['schema', 'table', 'name'],
    indexes: ['schema', 'name'],
    fks: ['schema', 'table', 'name'],
    pks: ['schema', 'table', 'name'],
    uniques: ['schema', 'table', 'name'],
    checks: ['schema', 'table', 'name'],
    sequences: ['schema', 'name'],
    roles: ['name'],
    privileges: ['schema', 'table', 'grantor', 'grantee', 'type'],
    policies: ['schema', 'table', 'name'],
    views: ['schema', 'name'],
    procedures: ['schema', 'name'],
  },
  edges: {
    tables: [{ to: 'schemas', scalars: [['name', 'schema']] }],
    enums: [{ to: 'schemas', scalars: [['name', 'schema']] }],
    sequences: [{ to: 'schemas', scalars: [['name', 'schema']] }],
    views: [{ to: 'schemas', scalars: [['name', 'schema']] }],
    procedures: [{ to: 'schemas', scalars: [['name', 'schema']] }],
    checks: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
    ],
    policies: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      { to: 'roles', scalars: [], list: { target: 'name', field: 'roles' } },
    ],
    privileges: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      { to: 'roles', scalars: [['name', 'grantee']] },
      { to: 'roles', scalars: [['name', 'grantor']] },
    ],
    columns: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      {
        to: 'enums',
        scalars: [
          ['schema', 'typeSchema'],
          ['name', 'type'],
        ],
        when: (row) =>
          typeof row.typeSchema === 'string' && row.typeSchema !== '' && row.typeSchema !== 'pg_catalog',
      },
    ],
    indexes: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      {
        to: 'columns',
        scalars: [
          ['schema', 'schema'],
          ['table', 'table'],
        ],
        list: { target: 'name', field: 'columns', pick: 'value', skipWhen: 'isExpression' },
      },
    ],
    pks: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      {
        to: 'columns',
        scalars: [
          ['schema', 'schema'],
          ['table', 'table'],
        ],
        list: { target: 'name', field: 'columns' },
      },
    ],
    uniques: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      {
        to: 'columns',
        scalars: [
          ['schema', 'schema'],
          ['table', 'table'],
        ],
        list: { target: 'name', field: 'columns' },
      },
    ],
    fks: [
      {
        to: 'tables',
        scalars: [
          ['schema', 'schema'],
          ['name', 'table'],
        ],
      },
      {
        to: 'columns',
        scalars: [
          ['schema', 'schema'],
          ['table', 'table'],
        ],
        list: { target: 'name', field: 'columns' },
      },
      {
        to: 'tables',
        scalars: [
          ['schema', 'schemaTo'],
          ['name', 'tableTo'],
        ],
      },
      {
        to: 'columns',
        scalars: [
          ['schema', 'schemaTo'],
          ['table', 'tableTo'],
        ],
        list: { target: 'name', field: 'columnsTo' },
      },
    ],
  },
};

deepFreeze(KIT_V1_DDL);

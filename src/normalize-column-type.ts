import { TYPE_ALIASES } from './constants/type-aliases.constant';

/**
 * A column type in one form for comparing the snapshot with the database: lower case, without
 * quotes and schema, `timestamp (0)` → `timestamp(0)`, `numeric(10, 2)` →
 * `numeric(10,2)` (drizzle writes a space, `format_type` does not), synonyms → the Postgres name,
 * `timestamp`/`time` without a zone get an explicit `without time zone`, as `format_type` prints them.
 */
export function normalizeColumnType(type: string): string {
  let value = type
    .trim()
    .toLowerCase()
    .replaceAll('"', '')
    .replace(/\s+\(/g, '(')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ' ');
  value = value.replace(/^[a-z_][a-z0-9_]*\.(?=[a-z_])/, '');
  for (const [pattern, replacement] of TYPE_ALIASES) {
    value = value.replace(pattern, replacement);
  }
  if (/^(timestamp|time)(\(\d+\))?(\[\])*$/.test(value)) {
    value = value.replace(/^(timestamp|time)(\(\d+\))?/, '$1$2 without time zone');
  }
  return value;
}

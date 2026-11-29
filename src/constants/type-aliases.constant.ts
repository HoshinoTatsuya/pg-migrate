/**
 * How a type is written in a drizzle-kit snapshot → how Postgres `format_type`
 * prints it. serial is integer with DEFAULT nextval: in the snapshot it is a type, in the database it is not.
 * A synonym is replaced in an array too (`int[]` → `integer[]`), the precision of a type with
 * a time zone goes before the zone (`timestamptz(3)` → `timestamp(3) with time zone`), and
 * `char` without a length is `character(1)`, as Postgres creates it.
 */
export const TYPE_ALIASES: ReadonlyArray<readonly [RegExp, string]> = Object.freeze([
  [/^varchar\b/, 'character varying'],
  [/^char\b/, 'character'],
  [/^serial(?=(?:\[\])*$)/, 'integer'],
  [/^serial4(?=(?:\[\])*$)/, 'integer'],
  [/^bigserial(?=(?:\[\])*$)/, 'bigint'],
  [/^serial8(?=(?:\[\])*$)/, 'bigint'],
  [/^smallserial(?=(?:\[\])*$)/, 'smallint'],
  [/^int(?=(?:\[\])*$)/, 'integer'],
  [/^int4(?=(?:\[\])*$)/, 'integer'],
  [/^int8(?=(?:\[\])*$)/, 'bigint'],
  [/^int2(?=(?:\[\])*$)/, 'smallint'],
  [/^bool(?=(?:\[\])*$)/, 'boolean'],
  [/^float8(?=(?:\[\])*$)/, 'double precision'],
  [/^float4(?=(?:\[\])*$)/, 'real'],
  [/^decimal\b/, 'numeric'],
  [/^timestamptz(\(\d+\))?(?=(?:\[\])*$)/, 'timestamp$1 with time zone'],
  [/^timetz(\(\d+\))?(?=(?:\[\])*$)/, 'time$1 with time zone'],
  [/^character(?=(?:\[\])*$)/, 'character(1)'],
]);

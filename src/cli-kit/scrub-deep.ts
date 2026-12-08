/**
 * A report value with every string passed through the scrubber BEFORE serialisation: a secret containing `"`
 * or `\` is escaped by `JSON.stringify`, and a scrubber run over the serialised text would no longer find it.
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export function scrubDeep(value: unknown, scrub: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return scrub(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubDeep(item, scrub));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [scrub(key), scrubDeep(item, scrub)]),
    );
  }
  return value;
}

/**
 * Why the connection URL in the environment variable `name` is refused, or `null`; the text never carries the
 * value. Refused: a scheme other than `postgres://`/`postgresql://` (without one, node-postgres reads
 * `user:password@host/db` as a database name holding most of the password), a URL that does not parse, and an
 * `@` after the host part: an unencoded `/ ? #` in the password ends the host part early, so the URL parser and
 * node-postgres read the user name as the host and the rest of the password as the port and the database
 * (`postgres://app:5544/xy@db/app` is host `app`, port `5544`, database `xy@db/app`) and print them as such.
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export function postgresUrlProblem(name: string, value: string): string | null {
  if (!/^postgres(?:ql)?:\/\//i.test(value)) {
    return `${name} must start with postgres:// or postgresql://`;
  }
  const encode = 'percent-encode reserved characters of the password (encodeURIComponent)';
  try {
    // The parse error is not kept: Node.js stores the input (the password) on it.
    new URL(value);
  } catch {
    return `${name} is not a valid URL; ${encode}`;
  }
  const rest = value.replace(/^postgres(?:ql)?:\/\//i, '');
  const hostEnd = rest.search(/[/?#]/);
  if (hostEnd >= 0 && rest.slice(hostEnd).includes('@')) {
    return (
      `${name} has an "@" after the host part: a "/", "?" or "#" in the password ends the host part early ` +
      `(the user name would be read as the host); ${encode}, and write a "@" in the database name or a query value as %40`
    );
  }
  return null;
}

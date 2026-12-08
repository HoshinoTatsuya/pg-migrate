import { looksLikeConnectionString } from './looks-like-connection-string';

/**
 * Every form in which a secret of the connection can reach an output, for the scrubber (`createScrubber`).
 *
 * Sources: the value of each environment variable in `names` (a connection URL), each command-line token that
 * looks like a connection string (`looksLikeConnectionString`: refused later, but scrubbed before), and
 * `PGPASSWORD`. For a connection string: the whole string; the password after EVERY `@` that ends a
 * `user:password` prefix (an unencoded `/ ? # @` in the password moves the URL parser's split, so the first and
 * the last `@` both matter: `postgres://app:5544/xy@db/app` parses as host `app`, port `5544`); the password as
 * the URL parser serialises it; `password=` and `sslpassword=` in a query string or a `key=value` DSN.
 *
 * Each candidate in several forms: as written, percent-decoded (with `+` as `+` and as a space), re-encoded with
 * `encodeURIComponent`, half-decoded with `decodeURI` (reserved characters stay encoded: node-postgres reads a
 * database name from the URL path that way, and the server repeats it), and each of those JSON-escaped (`"` and `\` change inside a JSON string, so a scrubber
 * run over JSON text would miss the raw form). Empty strings are left out (an empty secret matches everywhere);
 * longest first. An unencoded `@` gives more than one candidate: a prefix of the password may garble some
 * text, which is the price of never printing it.
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export function secretForms(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
  argv: readonly string[],
): string[] {
  const forms = new Set<string>();
  const add = (raw: string | null | undefined): void => {
    if (raw === undefined || raw === null || raw === '') {
      return;
    }
    const variants = new Set<string>([raw]);
    for (const decode of [
      (text: string) => decodeURIComponent(text),
      (text: string) => decodeURIComponent(text.replaceAll('+', ' ')),
    ]) {
      try {
        variants.add(decode(raw));
      } catch {
        // A broken escape: the raw form is enough.
      }
    }
    for (const variant of [...variants]) {
      const encoded = encodeURIComponent(variant);
      variants.add(encoded);
      // decodeURI leaves the reserved characters encoded: node-postgres reads the database name of a URL that
      // way, and the server repeats it ("database ... does not exist").
      variants.add(decodeURI(encoded));
      try {
        variants.add(decodeURI(variant));
      } catch {
        // A broken escape: the other forms are enough.
      }
    }
    for (const variant of variants) {
      if (variant !== '') {
        forms.add(variant);
        forms.add(JSON.stringify(variant).slice(1, -1));
      }
    }
  };
  const ofConnectionString = (value: string): void => {
    add(value);
    const rest = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    for (let at = rest.indexOf('@'); at >= 0; at = rest.indexOf('@', at + 1)) {
      const userinfo = rest.slice(0, at);
      const colon = userinfo.indexOf(':');
      if (colon >= 0 && !/[/?#@]/.test(userinfo.slice(0, colon))) {
        add(userinfo.slice(colon + 1));
      }
    }
    try {
      const url = new URL(value);
      add(url.password);
      for (const key of ['password', 'sslpassword']) {
        for (const query of url.searchParams.getAll(key)) {
          add(query);
        }
      }
    } catch {
      // Not a URL: the text forms around cover it.
    }
    for (const match of value.matchAll(/[?&](?:ssl)?password=([^&#]*)/gi)) {
      add(match[1]);
    }
    for (const match of value.matchAll(/(?:^|\s)(?:ssl)?password\s*=\s*('(?:[^'\\]|\\.)*'|\S+)/gi)) {
      add(match[1]?.replace(/^'|'$/g, ''));
    }
  };
  for (const name of new Set(names)) {
    const value = env[name];
    if (value !== undefined && value !== '') {
      ofConnectionString(value);
    }
  }
  for (const token of argv) {
    if (looksLikeConnectionString(token)) {
      ofConnectionString(token);
    }
  }
  add(env.PGPASSWORD);
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * Every form in which a connection string's secrets can reach output: the whole string; the password as written
 * (percent-encoded), decoded, re-encoded (`encodeURIComponent` can differ from what was written) and as the URL
 * parser serialises it; the values of `password=` and `sslpassword=` (query string or `key=value` form), raw and
 * decoded. Works on strings that do not parse as a URL too: a scheme-less string or a bad port still carries
 * the password. An unencoded `@` in the password gives more than one candidate; all are removed (a prefix of the
 * password garbles some text, which is the price of not printing it).
 */
export function secretsOfConnectionString(value: string): string[] {
  const found = new Set<string>([value]);
  const add = (raw: string | null | undefined): void => {
    if (raw === undefined || raw === null || raw === '') {
      return;
    }
    found.add(raw);
    for (const transform of [
      (text: string) => decodeURIComponent(text),
      (text: string) => decodeURIComponent(text.replaceAll('+', ' ')),
    ]) {
      try {
        const decoded = transform(raw);
        found.add(decoded);
        found.add(encodeURIComponent(decoded));
      } catch {
        // A broken escape: the raw form is enough.
      }
    }
  };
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
    add(url.searchParams.get('password'));
    add(url.searchParams.get('sslpassword'));
  } catch {
    // Not a URL: the text forms above and below cover it.
  }
  for (const match of value.matchAll(/[?&](?:ssl)?password=([^&#]*)/gi)) {
    add(match[1]);
  }
  for (const match of value.matchAll(/(?:^|\s)(?:ssl)?password\s*=\s*('(?:[^'\\]|\\.)*'|\S+)/gi)) {
    add(match[1]?.replace(/^'|'$/g, ''));
  }
  return [...found].filter((secret) => secret !== '');
}

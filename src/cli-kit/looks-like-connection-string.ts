/**
 * A command-line token that carries a connection string: a URL (`://`), `user:password@host` without a scheme
 * (node-postgres would accept it), or a keyword DSN with `password=`/`sslpassword=`. Such a token is refused
 * WITHOUT echoing it: the process list and CI logs show arguments. A Windows path (`C:\dir@x`, `C:/dir@x`) is
 * not one; a value such as `app:v2@x` is (name it without `:…@`).
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export function looksLikeConnectionString(token: string): boolean {
  return (
    token.includes('://') ||
    (!/^[A-Za-z]:[\\/]/.test(token) && /^[^\s/\\:@]+:[^\s@]*@/.test(token)) ||
    /(?:^|[\s?&])(?:ssl)?password\s*=/i.test(token)
  );
}

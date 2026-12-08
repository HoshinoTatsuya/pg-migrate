/** A command-line token that carries a connection string (URL or `password=` DSN): refused, never echoed. */
export function looksLikeConnectionString(token: string): boolean {
  return token.includes('://') || /(?:^|[\s?&])(?:ssl)?password\s*=/i.test(token);
}

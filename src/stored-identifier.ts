import { postgresIdentifier } from './postgres-identifier';

/** An identifier of an SQL text as the catalog spells it: an unquoted one in lower case (ASCII letters only), 63 bytes. */
export function storedIdentifier(ident: string): string {
  return postgresIdentifier(
    ident.startsWith('"')
      ? ident.slice(1, -1).replaceAll('""', '"')
      : ident.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
  );
}

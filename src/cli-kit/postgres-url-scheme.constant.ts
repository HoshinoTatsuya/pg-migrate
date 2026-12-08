/**
 * The accepted URL schemes. A string without a scheme is not refused by node-postgres: `user:secret@host/db`
 * parses with most of the password as the database name, which then appears in server errors.
 */
export const POSTGRES_URL_SCHEME = /^postgres(?:ql)?:\/\//i;

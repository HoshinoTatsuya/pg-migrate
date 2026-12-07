// How test-fixtures/drizzle-kit-1/evolve and evolve.expected-states.json were made (kept for the record; the
// specs read only the output). A drizzle-kit 1.0.0-rc.6 folder through a schema history: add/drop/rename of
// tables, columns, indexes, enums and a schema, two branches and their merge, a custom migration. Then
// drizzle-kit's OWN reconstruction (its internal `reconstruct` / `startingState`) of every migration and of
// every prefix of the folder is written to expected-states.json: the oracle the pg-migrate rebuild is
// compared with (src/kit-v1-state.spec.ts). The writing of the oracle imports a drizzle-kit internal chunk
// by its file name pattern, so it is tied to that drizzle-kit build.
// Usage: node evolve.generate.mjs <dir with drizzle-kit@1.0.0-rc.6 and drizzle-orm@1.0.0-rc.6 installed> <out-dir>/evolve
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kitDir, outDir] = process.argv.slice(2);
const bin = join(kitDir, 'node_modules', 'drizzle-kit', 'bin.js');
const schemaFile = join(kitDir, 'gen-schema.js');
const oracleOnly = process.argv[4] === '--oracle-only';
if (!oracleOnly) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const HEAD = `import { sql } from 'drizzle-orm';
import { pgTable, pgSchema, pgEnum, serial, text, integer, varchar, timestamp, boolean, numeric, index, uniqueIndex, unique, check, primaryKey } from 'drizzle-orm/pg-core';
`;
const f = (flags) => {
  const s = new Set(flags);
  const has = (x) => s.has(x);
  const enumName = has('enumRenamed') ? 'post_status' : 'status';
  const enumValues = has('enumRenamed') ? "['draft', 'published', 'archived']" : "['draft', 'published']";
  const postsName = has('postsRenamed') ? 'articles' : 'posts';
  const nameCol = has('nameRenamed') ? 'full_name' : 'name';
  const authorCol = has('authorRenamed') ? 'writer_id' : 'author_id';
  const schemaName = has('schemaRenamed') ? 'accounting' : 'billing';
  let src = HEAD;
  src += `export const status = pgEnum('${enumName}', ${enumValues});\n`;
  src += `export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  name: text('${nameCol}')${has('nameNotNull') ? '.notNull()' : ''},
  ${has('bio') ? "bio: text('bio')," : ''}
  ${has('avatar') ? "avatar: text('avatar')," : ''}
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index('users_name_idx').on(t.name)${has('bio') ? ", index('users_bio_idx').on(t.bio)" : ''}${has('avatarIdx') ? ", index('users_avatar_idx').on(t.avatar)" : ''}]);\n`;
  src += `export const posts = pgTable('${postsName}', {
  id: serial('id').primaryKey(),
  authorId: integer('${authorCol}').notNull().references(() => users.id),
  title: ${has('titleVarchar') ? "varchar('title', { length: 500 })" : "text('title')"}.notNull(),
  status: status('status').default('draft').notNull(),
  tags: text('tags').array(),
  published: boolean('published').default(false),
}, (t) => [uniqueIndex('posts_title_idx').on(t.title), check('posts_title_not_empty', sql\`\${t.title} <> ''\`)]);\n`;
  src += `export const postTags = pgTable('post_tags', {
  postId: integer('post_id').notNull().references(() => posts.id, { onDelete: 'cascade' }),
  tag: text('tag').notNull(),
}, (t) => [primaryKey({ columns: [t.postId, t.tag] })]);\n`;
  src += `export const counters = pgTable('counters', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  value: integer('value').notNull().default(0),
  doubled: integer('doubled').generatedAlwaysAs(sql\`value * 2\`),
});\n`;
  if (has('comments')) {
    src += `export const comments = pgTable('comments', {
  id: serial('id').primaryKey(),
  postId: integer('post_id').notNull().references(() => posts.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
}, (t) => [unique('comments_post_body_key').on(t.postId, t.body)]);\n`;
  }
  if (has('billing')) {
    src += `export const billing = pgSchema('${schemaName}');
export const currency = billing.enum('currency', ['usd', 'eur']);
export const invoices = billing.table('invoices', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  currency: currency('currency').notNull().default('usd'),
}, (t) => [index('invoices_user_idx').on(t.userId)]);\n`;
  }
  if (has('labels')) {
    src += `export const labels = pgTable('labels', {
  id: serial('id').primaryKey(),
  label: varchar('label', { length: 64 }).notNull().unique(),
});\n`;
  }
  return src;
};

const generate = async (name, flags, hints = [], extra = []) => {
  writeFileSync(schemaFile, f(flags));
  const args = [bin, 'generate', '--dialect', 'postgresql', '--schema', schemaFile, '--out', outDir, '--name', name, ...extra];
  if (hints.length > 0) args.push('--hints', JSON.stringify(hints));
  const out = execFileSync(process.execPath, args, { cwd: kitDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (/missing_hints|no_changes/.test(out)) throw new Error(`${name}: ${out}`);
  process.stdout.write(`${name}: ${out.trim().split('\n').at(-1)}\n`);
  await wait(1100);
};
const rename = (kind, from, to) => ({ type: 'rename', kind, from, to });

if (!oracleOnly) {
const base = ['postsRenamed0'];
let flags = [...base];
await generate('init', flags);
flags = [...flags, 'bio'];
await generate('users_bio', flags);
flags = [...flags, 'postsRenamed', 'nameRenamed'];
await generate('renames', flags, [
  rename('table', ['public', 'posts'], ['public', 'articles']),
  rename('column', ['public', 'users', 'name'], ['public', 'users', 'full_name']),
]);
flags = flags.filter((x) => x !== 'bio');
flags = [...flags, 'comments'];
await generate('comments_drop_bio', flags);
flags = [...flags, 'enumRenamed', 'titleVarchar', 'nameNotNull'];
await generate('enum_rename', flags, [rename('enum', ['public', 'status'], ['public', 'post_status'])]);
flags = [...flags, 'billing'];
await generate('billing', flags);
flags = [...flags, 'schemaRenamed'];
await generate('schema_rename', flags, [rename('schema', ['billing'], ['accounting'])]);
flags = flags.filter((x) => x !== 'comments');
flags = [...flags, 'authorRenamed'];
await generate('drop_comments', flags, [rename('column', ['public', 'articles', 'author_id'], ['public', 'articles', 'writer_id'])]);
// Two branches from the same parent: labels first, then avatar generated without labels in the folder.
await generate('branch_labels', [...flags, 'labels']);
const parked = join(kitDir, 'parked');
rmSync(parked, { recursive: true, force: true });
const labelsFolder = readdirSync(outDir).find((n) => n.endsWith('_branch_labels'));
renameSync(join(outDir, labelsFolder), parked);
await generate('branch_avatar', [...flags, 'avatar']);
renameSync(parked, join(outDir, labelsFolder));
flags = [...flags, 'labels', 'avatar', 'avatarIdx'];
await generate('merge', flags);
await generate('backfill', flags, [], ['--custom']);
const custom = readdirSync(outDir).find((n) => n.endsWith('_backfill'));
writeFileSync(join(outDir, custom, 'migration.sql'), "UPDATE \"users\" SET \"avatar\" = '' WHERE \"avatar\" IS NULL;\n");
}

// The oracle: drizzle-kit's own reconstruction of every migration, and of every prefix of the folder.
const chunks = join(kitDir, 'node_modules', 'drizzle-kit', 'chunks');
const folderChunk = readdirSync(chunks).find((n) => /^folder-.*\.js$/.test(n));
const { s: readFolder, f: reconstruct, p: startingState, l: withoutMigrations } = await import(pathToFileURL(join(chunks, folderChunk)).href);
const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
const sortRows = (rows) => rows.map((r) => JSON.stringify(canonical(r))).sort().map((r) => JSON.parse(r));
const stored = readFolder(outDir);
const names = readdirSync(outDir).filter((n) => existsSync(join(outDir, n, 'snapshot.json'))).sort();
const byMigration = {};
for (const file of stored.files) {
  byMigration[file.folder] = sortRows(reconstruct(stored.snapshots, file.snapshot.id).entities.list());
}
const byPrefix = {};
for (let i = 1; i <= names.length; i += 1) {
  const kept = withoutMigrations(stored, names.slice(i).map((n) => join(outDir, n)));
  byPrefix[names[i - 1]] = sortRows(startingState(kept.snapshots, kept.leafIds).entities.list());
}
// One entity per line, so that a diff of the oracle reads entity by entity.
const section = (name, states) =>
  ` "${name}": {\n${Object.keys(states).sort().map((key) => `  "${key}": [\n${states[key].map((row) => `   ${JSON.stringify(row)}`).join(',\n')}\n  ]`).join(',\n')}\n }`;
writeFileSync(join(outDir, '..', 'evolve.expected-states.json'), `{\n${section('byMigration', byMigration)},\n${section('byPrefix', byPrefix)}\n}\n`);
console.log('migrations:', names.length);

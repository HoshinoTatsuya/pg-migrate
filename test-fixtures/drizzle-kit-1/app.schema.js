// drizzle-kit 1.0.0-rc.6 schema of test-fixtures/drizzle-kit-1/app (three `drizzle-kit generate` runs: without `bio`, with it, with its index).
// The third migration.sql was then edited by hand: `-- pg-migrate:no-transaction` and CREATE INDEX CONCURRENTLY.
import { pgTable, serial, text, integer, index, uniqueIndex, varchar, timestamp, boolean, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  name: text("name"),
  bio: text("bio"),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("users_name_idx").on(t.name), index("users_bio_idx").on(t.bio)]);
export const posts = pgTable('posts', {
  id: serial('id').primaryKey(),
  authorId: integer('author_id').notNull().references(() => users.id),
  title: text('title').notNull(),
  tags: text('tags').array(),
  published: boolean('published').default(false),
}, (t) => [uniqueIndex('posts_title_idx').on(t.title), check('posts_title_not_empty', sql`${t.title} <> ''`)]);

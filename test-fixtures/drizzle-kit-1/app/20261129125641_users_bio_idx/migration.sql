-- pg-migrate:no-transaction
CREATE INDEX CONCURRENTLY "users_bio_idx" ON "users" ("bio");
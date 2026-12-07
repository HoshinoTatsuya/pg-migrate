CREATE TABLE "comments" (
	"id" serial PRIMARY KEY,
	"post_id" integer NOT NULL,
	"body" text NOT NULL,
	CONSTRAINT "comments_post_body_key" UNIQUE("post_id","body")
);
--> statement-breakpoint
DROP INDEX "users_bio_idx";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "bio";--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_post_id_articles_id_fkey" FOREIGN KEY ("post_id") REFERENCES "articles"("id") ON DELETE CASCADE;
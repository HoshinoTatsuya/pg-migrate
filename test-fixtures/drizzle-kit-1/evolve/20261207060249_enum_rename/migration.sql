ALTER TYPE "status" RENAME TO "post_status";--> statement-breakpoint
ALTER TYPE "post_status" ADD VALUE 'archived';--> statement-breakpoint
ALTER TABLE "articles" ALTER COLUMN "title" SET DATA TYPE varchar(500) USING "title"::varchar(500);--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "full_name" SET NOT NULL;
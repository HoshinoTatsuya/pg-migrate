CREATE SCHEMA "billing";
--> statement-breakpoint
CREATE TYPE "billing"."currency" AS ENUM('usd', 'eur');--> statement-breakpoint
CREATE TABLE "billing"."invoices" (
	"id" serial PRIMARY KEY,
	"user_id" integer NOT NULL,
	"amount" numeric(12,2) NOT NULL,
	"currency" "billing"."currency" DEFAULT 'usd'::"billing"."currency" NOT NULL
);
--> statement-breakpoint
CREATE INDEX "invoices_user_idx" ON "billing"."invoices" ("user_id");--> statement-breakpoint
ALTER TABLE "billing"."invoices" ADD CONSTRAINT "invoices_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id");
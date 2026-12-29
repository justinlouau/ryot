ALTER TABLE "upgrade_outcome" ADD COLUMN "occurred_at" timestamp(3) with time zone;--> statement-breakpoint
ALTER TABLE "upgrade_outcome" ADD COLUMN "detail" jsonb;
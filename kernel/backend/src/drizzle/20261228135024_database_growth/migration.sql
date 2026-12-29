CREATE TABLE "plugin_cron_slot" (
	"target" text PRIMARY KEY,
	"slot" timestamp(3) with time zone NOT NULL,
	"pending" boolean NOT NULL,
	"installation_id" text,
	"plugin_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_trigger" ADD COLUMN "payload_digest" text;--> statement-breakpoint
ALTER TABLE "definition_entity_schema" ADD COLUMN "freshness_properties" text[];--> statement-breakpoint
ALTER TABLE "derived_fold_signature" ADD COLUMN "signature_hash" text;--> statement-breakpoint
UPDATE "derived_fold_signature" SET "signature_hash" = encode(sha256(convert_to("signature"::text, 'UTF8')), 'hex');--> statement-breakpoint
ALTER TABLE "derived_fold_signature" ALTER COLUMN "signature_hash" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "derived_fold_signature" DROP COLUMN "signature";--> statement-breakpoint
DROP INDEX "entity_check_after_idx";--> statement-breakpoint
ALTER TABLE "entity" RENAME COLUMN "check_after" TO "interest_until";--> statement-breakpoint
ALTER TABLE "entity" ADD COLUMN "check_after" timestamp(3) with time zone DEFAULT now() + interval '7 days' NOT NULL;--> statement-breakpoint
ALTER TABLE "signal_schedule_delivery" DROP COLUMN "trigger_id";--> statement-breakpoint
CREATE INDEX "entity_check_after_idx" ON "entity" ("check_after","id") WHERE "provider_id" is not null;--> statement-breakpoint
CREATE INDEX "automation_trigger_payload_idx" ON "automation_trigger" ("created_at","id") WHERE "payload" is not null;--> statement-breakpoint
CREATE INDEX "script_run_live_trigger_idx" ON "script_run" ("trigger_id") WHERE "status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "workflow_execution_record_idx" ON "workflow_execution" ("cleared_at") WHERE "cleared_at" is not null and "workflow_name" = "root_workflow_name" and "execution_id" = "root_execution_id";--> statement-breakpoint
ALTER TABLE "plugin_cron_slot" ADD CONSTRAINT "plugin_cron_slot_installation_id_plugin_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "plugin_installation"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plugin_cron_slot" ADD CONSTRAINT "plugin_cron_slot_plugin_id_plugin_id_fkey" FOREIGN KEY ("plugin_id") REFERENCES "plugin"("id") ON DELETE CASCADE;--> statement-breakpoint
DELETE FROM "automation_trigger" "unheard" WHERE "unheard"."category" = 'signal' AND "unheard"."blocked_reason" IS NULL AND NOT EXISTS (SELECT 1 FROM "script_run" "own" WHERE "own"."trigger_id" = "unheard"."id") AND EXISTS (SELECT 1 FROM "script_run" "parent" WHERE "parent"."id" = "unheard"."parent_run_id" AND "parent"."status" IN ('succeeded', 'failed', 'skipped'));

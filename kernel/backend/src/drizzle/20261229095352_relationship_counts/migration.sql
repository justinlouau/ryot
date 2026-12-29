CREATE TABLE "relationship_count" (
	"user_id" text,
	"count" integer NOT NULL,
	"source_entity_id" text NOT NULL,
	"relationship_schema_plugin_id" text,
	"relationship_schema_slug" text NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "relationship_count_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1)
);
--> statement-breakpoint
CREATE INDEX "relationship_count_source_schema_idx" ON "relationship_count" ("source_entity_id","relationship_schema_slug");--> statement-breakpoint
CREATE INDEX "relationship_count_unsettled_idx" ON "relationship_count" ("id") WHERE not "settled";
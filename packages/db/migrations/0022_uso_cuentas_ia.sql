CREATE TABLE "engine_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile" text DEFAULT '' NOT NULL,
	"engine" "engine" NOT NULL,
	"window" text NOT NULL,
	"status" text NOT NULL,
	"utilization" double precision,
	"resets_at" timestamp with time zone,
	"observed_at" timestamp with time zone NOT NULL,
	"run_id" uuid,
	CONSTRAINT "engine_usage_account_window_unique" UNIQUE("profile","engine","window")
);
--> statement-breakpoint
ALTER TABLE "engine_usage" ADD CONSTRAINT "engine_usage_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;
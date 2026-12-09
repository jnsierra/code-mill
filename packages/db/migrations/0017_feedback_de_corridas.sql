CREATE TABLE "flow_run_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flow_run_id" uuid NOT NULL,
	"analysis_run_id" uuid NOT NULL,
	"expected" text NOT NULL,
	"delivered" text NOT NULL,
	"input_files" jsonb NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_run_feedback_analysis_run_id_unique" UNIQUE("analysis_run_id"),
	CONSTRAINT "flow_run_feedback_input_files_shape" CHECK (jsonb_typeof("flow_run_feedback"."input_files") = 'array')
);
--> statement-breakpoint
ALTER TABLE "flow_run_feedback" ADD CONSTRAINT "flow_run_feedback_flow_run_id_flow_runs_id_fk" FOREIGN KEY ("flow_run_id") REFERENCES "public"."flow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_run_feedback" ADD CONSTRAINT "flow_run_feedback_analysis_run_id_runs_id_fk" FOREIGN KEY ("analysis_run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_run_feedback" ADD CONSTRAINT "flow_run_feedback_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_run_feedback_flow_run_idx" ON "flow_run_feedback" USING btree ("flow_run_id");
CREATE TABLE "flow_run_test_guides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flow_run_id" uuid NOT NULL,
	"generation_run_id" uuid NOT NULL,
	"input_files" jsonb NOT NULL,
	"results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_run_test_guides_generation_run_id_unique" UNIQUE("generation_run_id"),
	CONSTRAINT "flow_run_test_guides_input_files_shape" CHECK (jsonb_typeof("flow_run_test_guides"."input_files") = 'array'),
	CONSTRAINT "flow_run_test_guides_results_shape" CHECK (jsonb_typeof("flow_run_test_guides"."results") = 'object')
);
--> statement-breakpoint
ALTER TABLE "flow_run_test_guides" ADD CONSTRAINT "flow_run_test_guides_flow_run_id_flow_runs_id_fk" FOREIGN KEY ("flow_run_id") REFERENCES "public"."flow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_run_test_guides" ADD CONSTRAINT "flow_run_test_guides_generation_run_id_runs_id_fk" FOREIGN KEY ("generation_run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_run_test_guides" ADD CONSTRAINT "flow_run_test_guides_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_run_test_guides_flow_run_idx" ON "flow_run_test_guides" USING btree ("flow_run_id");
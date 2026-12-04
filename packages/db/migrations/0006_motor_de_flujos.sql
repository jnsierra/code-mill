CREATE TYPE "public"."flow_run_status" AS ENUM('running', 'waiting_answer', 'waiting_emulator', 'cancelling', 'succeeded', 'failed', 'cancelled', 'timed_out');--> statement-breakpoint
CREATE TYPE "public"."flow_step_status" AS ENUM('running', 'succeeded', 'failed', 'cancelled', 'timed_out');--> statement-breakpoint
CREATE TABLE "flow_run_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "flow_run_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"flow_run_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_run_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flow_run_id" uuid NOT NULL,
	"step_key" text NOT NULL,
	"iteration" integer DEFAULT 1 NOT NULL,
	"type" text NOT NULL,
	"status" "flow_step_status" DEFAULT 'running' NOT NULL,
	"run_id" uuid,
	"input" jsonb,
	"output" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "flow_run_steps_step_iteration_unique" UNIQUE("flow_run_id","step_key","iteration"),
	CONSTRAINT "flow_run_steps_iteration_positive" CHECK ("flow_run_steps"."iteration" > 0)
);
--> statement-breakpoint
CREATE TABLE "flow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flow_id" uuid NOT NULL,
	"flow_version_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"origin" "run_origin" NOT NULL,
	"instruction" text NOT NULL,
	"requested_by_user_id" uuid,
	"status" "flow_run_status" DEFAULT 'running' NOT NULL,
	"branch_name" text NOT NULL,
	"resolved" jsonb NOT NULL,
	"cost_usd" numeric(12, 6),
	"max_cost_usd" numeric(12, 6),
	"deadline_at" timestamp with time zone NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "flow_runs_branch_prefix" CHECK ("flow_runs"."branch_name" like 'code-mill/_%'),
	CONSTRAINT "flow_runs_cost_not_negative" CHECK ("flow_runs"."cost_usd" is null or "flow_runs"."cost_usd" >= 0),
	CONSTRAINT "flow_runs_max_cost_positive" CHECK ("flow_runs"."max_cost_usd" is null or "flow_runs"."max_cost_usd" > 0),
	CONSTRAINT "flow_runs_resolved_object" CHECK (jsonb_typeof("flow_runs"."resolved") = 'object')
);
--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "flow_run_step_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "output" jsonb;--> statement-breakpoint
ALTER TABLE "flow_run_events" ADD CONSTRAINT "flow_run_events_flow_run_id_flow_runs_id_fk" FOREIGN KEY ("flow_run_id") REFERENCES "public"."flow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD CONSTRAINT "flow_run_steps_flow_run_id_flow_runs_id_fk" FOREIGN KEY ("flow_run_id") REFERENCES "public"."flow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD CONSTRAINT "flow_run_steps_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_flow_id_flows_id_fk" FOREIGN KEY ("flow_id") REFERENCES "public"."flows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_flow_version_fk" FOREIGN KEY ("flow_id","flow_version_id") REFERENCES "public"."flow_versions"("flow_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_run_events_flow_run_idx" ON "flow_run_events" USING btree ("flow_run_id","id");--> statement-breakpoint
CREATE INDEX "flow_run_steps_run_id_idx" ON "flow_run_steps" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "flow_runs_active_idx" ON "flow_runs" USING btree ("created_at") WHERE "flow_runs"."status" in ('running', 'waiting_answer', 'waiting_emulator', 'cancelling');--> statement-breakpoint
CREATE INDEX "flow_runs_created_at_idx" ON "flow_runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "flow_runs_agent_id_idx" ON "flow_runs" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "flow_runs_project_id_idx" ON "flow_runs" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_flow_run_step_id_flow_run_steps_id_fk" FOREIGN KEY ("flow_run_step_id") REFERENCES "public"."flow_run_steps"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_flow_run_step_id_idx" ON "runs" USING btree ("flow_run_step_id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_flow_step_without_slack" CHECK ("runs"."flow_run_step_id" is null or "runs"."slack_thread_ts" is null);
ALTER TABLE "runs" DROP CONSTRAINT "runs_slack_origin_has_thread";--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD COLUMN "slack_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "slack_channel_id" text;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "slack_thread_ts" text;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "slack_user_id" text;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "slack_reported_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "flow_runs_one_active_per_slack_thread_agent" ON "flow_runs" USING btree ("slack_channel_id","slack_thread_ts","agent_id") WHERE "flow_runs"."slack_thread_ts" is not null and "flow_runs"."status" in ('running', 'waiting_answer', 'waiting_emulator', 'cancelling');--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_slack_thread_complete" CHECK (("flow_runs"."slack_channel_id" is null) = ("flow_runs"."slack_thread_ts" is null));--> statement-breakpoint
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_slack_origin_has_thread" CHECK ("flow_runs"."origin" <> 'slack' or "flow_runs"."slack_thread_ts" is not null);--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_slack_origin_has_thread" CHECK ("runs"."origin" <> 'slack' or "runs"."slack_thread_ts" is not null or "runs"."flow_run_step_id" is not null);
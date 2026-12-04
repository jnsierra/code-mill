ALTER TABLE "flow_run_steps" ADD COLUMN "waiting_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD COLUMN "slack_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD COLUMN "slack_message_ts" text;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD COLUMN "answered_by_slack_user_id" text;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD CONSTRAINT "flow_run_steps_question_waits" CHECK ("flow_run_steps"."type" <> 'question' or "flow_run_steps"."status" <> 'running' or ("flow_run_steps"."waiting_until" is not null and "flow_run_steps"."run_id" is null));
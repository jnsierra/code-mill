CREATE TYPE "public"."run_kind" AS ENUM('agent', 'recording');--> statement-breakpoint
DROP INDEX "runs_queue_idx";--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "agent_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "agent_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "recording_capacity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "kind" "run_kind" DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "recording_test" text;--> statement-breakpoint
CREATE INDEX "runs_queue_idx" ON "runs" USING btree ("kind","created_at") WHERE "runs"."status" = 'queued';--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_recording_capacity_range" CHECK ("runners"."recording_capacity" between 0 and 1);--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_kind_shape" CHECK (("runs"."kind" = 'agent' and "runs"."agent_id" is not null and "runs"."agent_version_id" is not null and "runs"."recording_test" is null) or ("runs"."kind" = 'recording' and "runs"."agent_id" is null and "runs"."agent_version_id" is null and "runs"."recording_test" is not null and "runs"."repo_access" = 'read' and "runs"."work_branch" is null and "runs"."flow_run_step_id" is not null));
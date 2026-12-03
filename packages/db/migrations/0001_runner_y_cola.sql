ALTER TYPE "public"."runner_driver" ADD VALUE 'fake';--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "runner_event_cursor" integer DEFAULT 0 NOT NULL;
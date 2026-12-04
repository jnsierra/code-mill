CREATE TYPE "public"."repo_access" AS ENUM('read', 'write');--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "forbidden_branches" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "protected_paths" text[] DEFAULT '{.github/}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "forbidden_commit_prefixes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "repo_access" "repo_access" DEFAULT 'read' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "work_branch" text;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_write_has_work_branch" CHECK ("runs"."repo_access" <> 'write' or "runs"."work_branch" is not null);--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_work_branch_prefix" CHECK ("runs"."work_branch" is null or "runs"."work_branch" like 'code-mill/_%');
ALTER TABLE "agent_versions" ADD COLUMN "disallowed_tools" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "flow_run_steps" ADD COLUMN "answered_by_slack_user_name" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "git_author_name" text DEFAULT 'code-mill' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "git_author_email" text DEFAULT 'code-mill@localhost' NOT NULL;
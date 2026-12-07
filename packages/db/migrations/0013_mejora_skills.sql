CREATE TABLE "skill_improvements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"improvement_run_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"base_skill_version_id" uuid NOT NULL,
	"feedback" text NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"applied_version" integer,
	"created_by_user_id" uuid,
	"decided_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_improvements_improvement_run_id_unique" UNIQUE("improvement_run_id"),
	CONSTRAINT "skill_improvements_applied_shape" CHECK (("skill_improvements"."status" = 'applied') = ("skill_improvements"."applied_version" is not null))
);
--> statement-breakpoint
ALTER TABLE "skill_improvements" ADD CONSTRAINT "skill_improvements_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_improvements" ADD CONSTRAINT "skill_improvements_improvement_run_id_runs_id_fk" FOREIGN KEY ("improvement_run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_improvements" ADD CONSTRAINT "skill_improvements_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_improvements" ADD CONSTRAINT "skill_improvements_base_skill_version_id_skill_versions_id_fk" FOREIGN KEY ("base_skill_version_id") REFERENCES "public"."skill_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_improvements" ADD CONSTRAINT "skill_improvements_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_improvements" ADD CONSTRAINT "skill_improvements_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
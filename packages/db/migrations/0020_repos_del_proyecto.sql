CREATE TYPE "public"."project_repo_kind" AS ENUM('work', 'reference');--> statement-breakpoint
CREATE TABLE "project_repos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "project_repo_kind" DEFAULT 'work' NOT NULL,
	"repo_url" text NOT NULL,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"forbidden_branches" text[] DEFAULT '{}'::text[] NOT NULL,
	"protected_paths" text[] DEFAULT '{.github/}'::text[] NOT NULL,
	"forbidden_commit_prefixes" text[] DEFAULT '{}'::text[] NOT NULL,
	"git_account" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_repos_project_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "project_repos_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "project_repos_default_is_active_work" CHECK (not "project_repos"."is_default" or ("project_repos"."kind" = 'work' and "project_repos"."active"))
);
--> statement-breakpoint
ALTER TABLE "project_repos" ADD CONSTRAINT "project_repos_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_repos_one_default_per_project" ON "project_repos" USING btree ("project_id") WHERE "project_repos"."is_default";--> statement-breakpoint
-- Cada proyecto conserva su repo: pasa a ser su repo principal, con los mismos valores.
INSERT INTO "project_repos" ("project_id", "name", "kind", "repo_url", "default_branch", "forbidden_branches", "protected_paths", "forbidden_commit_prefixes", "git_account", "is_default", "active")
SELECT "id", 'principal', 'work', "repo_url", "default_branch", "forbidden_branches", "protected_paths", "forbidden_commit_prefixes", "git_account", true, true FROM "projects";--> statement-breakpoint
-- Un repo no cambia de proyecto (la función es la de la migración 0018).
CREATE TRIGGER "project_repos_project_immutable" BEFORE UPDATE OF project_id ON "project_repos" FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id) EXECUTE FUNCTION "forbid_project_change"();--> statement-breakpoint
-- Toda ejecución anterior trabajó sobre el único repo de su proyecto: el que ahora es el principal.
ALTER TABLE "runs" ADD COLUMN "repo_id" uuid;--> statement-breakpoint
UPDATE "runs" SET "repo_id" = "project_repos"."id" FROM "project_repos" WHERE "project_repos"."project_id" = "runs"."project_id" AND "project_repos"."is_default";--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "repo_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_repo_fk" FOREIGN KEY ("project_id","repo_id") REFERENCES "public"."project_repos"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- El repo de un agente es opcional (nulo: el principal) y del mismo proyecto.
ALTER TABLE "agents" ADD COLUMN "repo_id" uuid;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_repo_fk" FOREIGN KEY ("project_id","repo_id") REFERENCES "public"."project_repos"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "repo_url";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "default_branch";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "forbidden_branches";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "protected_paths";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "forbidden_commit_prefixes";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "git_account";
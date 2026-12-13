import {
  ENGINES,
  FLOW_RUN_STATUSES,
  FLOW_STEP_STATUSES,
  PROJECT_REPO_KINDS,
  REPO_ACCESS,
  RUNNER_DRIVERS,
  RUN_KINDS,
  RUN_ORIGINS,
  RUN_STATUSES,
  USER_ROLES,
} from '@code-mill/core';
import { pgEnum } from 'drizzle-orm/pg-core';

// Los valores salen de packages/core: una sola lista para la base, la API y el panel.
export const engineEnum = pgEnum('engine', ENGINES);
export const runOriginEnum = pgEnum('run_origin', RUN_ORIGINS);
export const runStatusEnum = pgEnum('run_status', RUN_STATUSES);
export const userRoleEnum = pgEnum('user_role', USER_ROLES);
export const runnerDriverEnum = pgEnum('runner_driver', RUNNER_DRIVERS);
export const repoAccessEnum = pgEnum('repo_access', REPO_ACCESS);
export const flowRunStatusEnum = pgEnum('flow_run_status', FLOW_RUN_STATUSES);
export const flowStepStatusEnum = pgEnum('flow_step_status', FLOW_STEP_STATUSES);
export const runKindEnum = pgEnum('run_kind', RUN_KINDS);
export const projectRepoKindEnum = pgEnum('project_repo_kind', PROJECT_REPO_KINDS);

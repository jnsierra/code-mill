import {
  ENGINES,
  REPO_ACCESS,
  RUNNER_DRIVERS,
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

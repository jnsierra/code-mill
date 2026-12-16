import type * as core from '@code-mill/core';
import type * as schema from './index.js';

/*
 * Comprobación al compilar: cada tabla y su esquema Zod de packages/core describen lo mismo.
 * Si alguien cambia una columna y olvida el esquema (o al revés), `pnpm typecheck` falla aquí.
 * Los campos sensibles se excluyen porque los esquemas de core no los llevan.
 */

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Row<T extends { $inferSelect: unknown }> = T['$inferSelect'];

type AllTrue<T extends true[]> = T;

export type CoreSync = AllTrue<
  [
    Same<Row<typeof schema.projects>, core.Project>,
    Same<Row<typeof schema.projectRepos>, core.ProjectRepo>,
    Same<Row<typeof schema.projectMembers>, core.ProjectMember>,
    Same<Row<typeof schema.projectSlackChannels>, core.ProjectSlackChannel>,
    Same<Row<typeof schema.projectSlackUsers>, core.ProjectSlackUser>,
    Same<Row<typeof schema.skills>, core.Skill>,
    Same<Row<typeof schema.skillVersions>, core.SkillVersion>,
    Same<Omit<Row<typeof schema.skillFiles>, 'content'>, core.SkillFile>,
    Same<Row<typeof schema.skillImprovements>, core.SkillImprovement>,
    Same<Row<typeof schema.agents>, core.Agent>,
    Same<Row<typeof schema.agentVersions>, core.AgentVersion>,
    Same<Row<typeof schema.agentVersionSkills>, core.AgentVersionSkill>,
    Same<Row<typeof schema.flows>, core.Flow>,
    Same<Row<typeof schema.flowVersions>, core.FlowVersion>,
    Same<Row<typeof schema.flowRuns>, core.FlowRun>,
    Same<Row<typeof schema.flowRunSteps>, core.FlowRunStep>,
    Same<Row<typeof schema.flowRunEvents>, core.FlowRunEvent>,
    Same<Row<typeof schema.flowRunFeedback>, core.FlowRunFeedback>,
    Same<Row<typeof schema.flowRunTestGuides>, core.FlowRunTestGuide>,
    Same<Omit<Row<typeof schema.runners>, 'tokenHash'>, core.Runner>,
    Same<Row<typeof schema.engineUsage>, core.EngineUsage>,
    Same<Row<typeof schema.runs>, core.Run>,
    Same<Row<typeof schema.runSkills>, core.RunSkill>,
    Same<Row<typeof schema.runEvents>, core.RunEvent>,
    Same<Row<typeof schema.runArtifacts>, core.RunArtifact>,
    Same<Omit<Row<typeof schema.secrets>, 'encryptedValue'>, core.Secret>,
    Same<Omit<Row<typeof schema.users>, 'passwordHash'>, core.User>,
    Same<Omit<Row<typeof schema.sessions>, 'tokenHash'>, core.Session>,
    Same<Row<typeof schema.auditLog>, core.AuditLogEntry>,
    Same<Row<typeof schema.settings>, core.SettingRow>,
    Same<Row<typeof schema.slackEvents>, core.SlackEvent>,
  ]
>;

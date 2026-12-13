import {
  REVIEW_OUTPUT_SCHEMA,
  WORK_BRANCH_PREFIX,
  buildFlowStepInstruction,
  buildRunPrompt,
  exampleFlowOutputs,
  flowExecutionProblems,
  selectFlowStepInputs,
  type FlowDefinition,
  type FlowStepPreviewResponse,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { latestAgentVersion, resolveAgentSkills } from '../agents/service.js';
import { HttpError } from '../http-error.js';
import { previewReferenceRepos } from '../projects/repos.js';
import { inProject } from '../projects/scope.js';
import { checkFlowDefinition } from './definitions.js';

const { agents } = schema;

const PREVIEW_REQUEST = '(aquí va el pedido de quien lanza el flujo)';
const PREVIEW_BRANCH = `${WORK_BRANCH_PREFIX}<id>`;
/** El branch base sale del proyecto con que se lance el flujo: aquí, un marcador. */
const PREVIEW_BASE_BRANCH = '<branch-base>';

/**
 * Lo que recibiría el agente de un paso Agente o Revisión si el flujo se lanzara ahora, con la
 * versión vigente de su agente. Arma el pedido y el prompt con las mismas funciones que el motor
 * (`selectFlowStepInputs`, `buildFlowStepInstruction`, `buildRunPrompt`) y los mismos argumentos
 * que `runs/service.ts` para un paso: en el lugar del pedido, de las salidas anteriores y de los
 * archivos van unos de ejemplo. Una Revisión se ve en su primera vuelta.
 *
 * Sirve a la versión guardada y al borrador del diseñador, que todavía puede tener problemas: se
 * devuelven junto al prompt. Los agentes se buscan solo en el proyecto del flujo.
 */
export async function previewFlowStep(
  db: Db,
  projectId: string,
  definition: FlowDefinition,
  key: string,
): Promise<FlowStepPreviewResponse> {
  const step = definition.steps.find((candidate) => candidate.key === key);
  if (!step) throw new HttpError(404, 'not_found', `El flujo no tiene el paso "${key}"`);
  if (step.type !== 'agent' && step.type !== 'review') {
    throw new HttpError(
      400,
      'invalid_request',
      'Solo los pasos Agente y Revisión tienen vista previa del prompt',
    );
  }
  const [agent] = await db
    .select()
    .from(agents)
    .where(inProject(agents, projectId, eq(agents.name, step.config.agent)));
  const version = agent ? await latestAgentVersion(db, agent.id) : undefined;
  if (!agent || !version) {
    throw new HttpError(409, 'conflict', `El agente "${step.config.agent}" no existe`);
  }

  const examples = exampleFlowOutputs(definition);
  const inputs = {
    ...selectFlowStepInputs(step.inputs, PREVIEW_REQUEST, examples),
    // Un archivo de ejemplo por cada paso del que recibe archivos.
    files: [...new Set(step.inputs.files.map((input) => input.step))].map((source) => ({
      step: source,
      files: [
        {
          artifactId: '00000000-0000-4000-8000-000000000000',
          name: 'archivo-de-ejemplo.png',
          sizeBytes: 48_000,
        },
      ],
    })),
  };
  // Una Revisión siempre lee y deja su salida fija; el motor le dice qué revisa y en qué vuelta.
  const repoAccess = step.type === 'review' ? 'read' : step.config.repoAccess;
  const instruction = buildFlowStepInstruction(
    step.type === 'review'
      ? {
          ...inputs,
          reviewing: {
            step: step.config.reviews,
            round: 1,
            maxRounds: step.config.maxRounds,
            previous: [],
          },
        }
      : inputs,
  );
  // El repo del paso: el que nombra (en una Revisión, el de su autor), si no el de su agente.
  const author =
    step.type === 'review'
      ? definition.steps.find((candidate) => candidate.key === step.config.reviews)
      : step;
  const [authorAgent] =
    author?.type === 'agent' && author.config.agent !== agent.name
      ? await db
          .select()
          .from(agents)
          .where(inProject(agents, projectId, eq(agents.name, author.config.agent)))
      : [agent];
  const reference = await previewReferenceRepos(db, projectId, {
    repoName: author?.type === 'agent' ? author.config.repo : undefined,
    agentRepoId: authorAgent?.repoId ?? null,
  });
  const checked = await checkFlowDefinition(db, projectId, definition);
  const skills = await resolveAgentSkills(db, version.id);
  return {
    step: step.key,
    agentName: agent.name,
    agentVersion: version.version,
    engine: version.engine,
    model: version.model,
    repoAccess,
    prompt: buildRunPrompt({
      parameters: version.parameters,
      rolePrompt: version.rolePrompt,
      instruction,
      writeBranch: repoAccess === 'write' ? PREVIEW_BRANCH : null,
      outputSchema: step.type === 'review' ? REVIEW_OUTPUT_SCHEMA : (step.config.output ?? null),
      bundle: step.type === 'agent' && repoAccess === 'write' && step.config.bundle === true,
      evidence:
        step.type === 'agent' && step.config.evidence === true
          ? { baseBranch: PREVIEW_BASE_BRANCH }
          : null,
      reference,
    }),
    skills: skills.map((skill) => ({ name: skill.name, version: skill.version })),
    problems: [...checked.problems, ...flowExecutionProblems(definition)],
  };
}

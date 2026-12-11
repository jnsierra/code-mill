import {
  isTerminalRunStatus,
  skillImprovementListResponseSchema,
  skillImprovementResponseSchema,
  type SkillImprovementView,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiRequest, errorMessage } from './api.js';
import { formatDate } from './lib/files.js';
import { diffLines, hasChanges } from './lib/diff.js';
import { Loading } from './Loading.js';
import { DiffBlock } from './pages/SkillsPage.js';
import { StatusBadge } from './StatusBadge.js';
import { useCanAdminister, useCanOperate } from './session.js';
import type { RunStatus } from '@code-mill/core';
import { useProjectScope } from './project.js';

const improvementsKey = (runId: string) => ['skill-improvements', runId] as const;

const STATUS_LABELS = {
  proposed: 'Propuesta',
  applied: 'Aplicada',
  rejected: 'Rechazada',
} as const;

interface Props {
  runId: string;
  finished: boolean;
  skills: { id: string; name: string; version: number }[];
}

/** "Mejorar skill": el operador describe qué hizo mal el agente y un admin decide la propuesta. */
export function SkillImprovements({ runId, finished, skills }: Props) {
  const scope = useProjectScope();
  const canOperate = useCanOperate();
  const client = useQueryClient();
  const [skillId, setSkillId] = useState(skills[0]?.id ?? '');
  const [feedback, setFeedback] = useState('');

  const list = useQuery({
    queryKey: scope.key(...improvementsKey(runId)),
    queryFn: () =>
      apiRequest(scope.api(`/runs/${runId}/skill-improvements`), {
        schema: skillImprovementListResponseSchema,
      }),
    // Mientras el mejorador trabaja, se vuelve a preguntar hasta que su ejecución termine.
    refetchInterval: (query) =>
      query.state.data?.improvements.some(
        (item) => item.status === 'proposed' && !isTerminalRunStatus(item.runStatus as RunStatus),
      )
        ? 3000
        : false,
  });
  const reload = () => client.invalidateQueries({ queryKey: scope.key(...improvementsKey(runId)) });

  const propose = useMutation({
    mutationFn: () =>
      apiRequest(scope.api(`/runs/${runId}/skill-improvements`), {
        method: 'POST',
        body: { skillId, feedback },
        schema: skillImprovementResponseSchema,
      }),
    onSuccess: async () => {
      setFeedback('');
      await reload();
    },
  });

  const items = list.data?.improvements ?? [];
  if (skills.length === 0 && items.length === 0) return null;

  return (
    <section className="card stack" aria-labelledby="mejora-titulo">
      <h2 id="mejora-titulo">Mejorar skills con IA</h2>
      {canOperate && finished && skills.length > 0 && (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            propose.mutate();
          }}
        >
          <label>
            Skill
            <select
              value={skillId}
              onChange={(event) => {
                setSkillId(event.target.value);
              }}
            >
              {skills.map((skill) => (
                <option key={skill.id} value={skill.id}>
                  {skill.name} v{skill.version}
                </option>
              ))}
            </select>
          </label>
          <label>
            ¿Qué hizo mal el agente?
            <textarea
              required
              rows={4}
              maxLength={4000}
              placeholder="Por ejemplo: empujó con --force aunque la skill no lo permite"
              value={feedback}
              onChange={(event) => {
                setFeedback(event.target.value);
              }}
            />
          </label>
          {propose.error != null && (
            <p className="notice error" role="alert">
              {errorMessage(propose.error)}
            </p>
          )}
          <div>
            <button
              type="submit"
              className="button primary"
              disabled={propose.isPending || feedback.trim() === ''}
            >
              Proponer mejora
            </button>
          </div>
        </form>
      )}
      {!finished && skills.length > 0 && (
        <p className="muted">Podrás proponer una mejora cuando la ejecución termine.</p>
      )}
      {list.isPending && <Loading label="Cargando mejoras…" rows={1} />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {items.map((item) => (
        <ImprovementCard key={item.id} item={item} onChange={reload} />
      ))}
    </section>
  );
}

function ImprovementCard({
  item,
  onChange,
}: {
  item: SkillImprovementView;
  onChange: () => Promise<unknown>;
}) {
  const scope = useProjectScope();
  const canAdminister = useCanAdminister();
  const client = useQueryClient();
  const finished = isTerminalRunStatus(item.runStatus as RunStatus);
  const stale = item.currentVersion !== item.baseVersion;

  const decide = useMutation({
    mutationFn: (action: 'apply' | 'reject') =>
      apiRequest(scope.api(`/skill-improvements/${item.id}/${action}`), {
        method: 'POST',
        ...(action === 'apply' ? { body: { expectedCurrentVersion: item.currentVersion } } : {}),
        schema: skillImprovementResponseSchema,
      }),
    onSuccess: async () => {
      await onChange();
      await client.invalidateQueries({ queryKey: scope.key('skills') });
    },
  });

  const lines =
    item.proposedSkillMd === null ? null : diffLines(item.currentSkillMd, item.proposedSkillMd);

  return (
    <article className="card stack">
      <div className="toolbar">
        <strong className="mono">
          {item.skillName} v{item.baseVersion}
        </strong>
        <span className="cell-sub">
          {STATUS_LABELS[item.status]}
          {item.appliedVersion !== null && ` · ahora v${item.appliedVersion}`} ·{' '}
          {formatDate(item.createdAt)}
        </span>
        <Link to={`../${item.improvementRunId}`} className="cell-sub">
          Ver ejecución del mejorador
        </Link>
      </div>
      <p>{item.feedback}</p>
      {item.status === 'proposed' && !finished && (
        <p className="notice info" role="status">
          <StatusBadge status={item.runStatus as RunStatus} /> El mejorador está trabajando…
        </p>
      )}
      {item.status === 'proposed' && item.proposalProblem !== null && (
        <p className="notice warn" role="status">
          {item.proposalProblem}
        </p>
      )}
      {item.status === 'proposed' && stale && (
        <p className="notice warn" role="status">
          La skill ya va en la v{item.currentVersion} y esta ejecución usó la v{item.baseVersion}.
          El diff es contra la vigente.
        </p>
      )}
      {lines !== null &&
        (hasChanges(lines) ? (
          <DiffBlock lines={lines} />
        ) : (
          <p className="muted">La propuesta es igual a la versión vigente.</p>
        ))}
      {decide.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(decide.error)}
        </p>
      )}
      {canAdminister && item.status === 'proposed' && lines !== null && (
        <div className="toolbar">
          <button
            type="button"
            className="button primary"
            disabled={decide.isPending || !hasChanges(lines)}
            onClick={() => {
              decide.mutate('apply');
            }}
          >
            Aceptar como v{item.currentVersion + 1}
          </button>
          <button
            type="button"
            className="button"
            disabled={decide.isPending}
            onClick={() => {
              decide.mutate('reject');
            }}
          >
            Rechazar
          </button>
        </div>
      )}
      {canAdminister && item.status === 'proposed' && lines === null && finished && (
        <div className="toolbar">
          <button
            type="button"
            className="button"
            disabled={decide.isPending}
            onClick={() => {
              decide.mutate('reject');
            }}
          >
            Descartar
          </button>
        </div>
      )}
    </article>
  );
}

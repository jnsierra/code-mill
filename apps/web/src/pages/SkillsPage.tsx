import {
  parseSkillMd,
  skillDetailResponseSchema,
  skillFilePathProblem,
  skillListResponseSchema,
  skillSaveResponseSchema,
  skillVersionContentSchema,
  type SaveSkillRequest,
  type SkillDetailResponse,
  type SkillVersionContent,
  compareText,
  trimSlashes,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ChangeEvent } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router';
import { apiRequest, errorMessage } from '../api.js';
import { diffLines, hasChanges } from '../lib/diff.js';
import { fileToBase64, formatBytes, formatDate } from '../lib/files.js';
import { useCanAdminister } from '../session.js';
import { Tabs } from '../Tabs.js';
import { Loading } from '../Loading.js';
import { Message } from './Message.js';
import { useProjectScope } from '../project.js';

const SKILLS_KEY = ['skills'] as const;

const TEMPLATE = `---
name: mi-skill
description: Qué hace esta skill y cuándo debe usarla el agente.
---

# Mi skill

Instrucciones para el agente.
`;

export function SkillsPage() {
  return (
    <Routes>
      <Route index element={<SkillList />} />
      <Route path="nueva" element={<NewSkill />} />
      <Route path=":id" element={<SkillDetail />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

function SkillList() {
  const scope = useProjectScope();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const picker = useRef<HTMLInputElement>(null);
  const list = useQuery({
    queryKey: scope.key(...SKILLS_KEY),
    queryFn: () => apiRequest(scope.api('/skills'), { schema: skillListResponseSchema }),
  });
  const importZip = useMutation({
    mutationFn: (file: File) =>
      apiRequest(scope.api('/skills/import'), {
        method: 'POST',
        raw: { data: file, contentType: 'application/zip' },
        schema: skillSaveResponseSchema,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: scope.key(...SKILLS_KEY) });
      await navigate(result.skill.id);
    },
  });

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Skills</h1>
          <p className="muted">Instrucciones y archivos que se copian al sandbox de un agente.</p>
        </div>
        {canEdit && (
          <div className="toolbar">
            <input
              ref={picker}
              type="file"
              accept=".zip,application/zip"
              hidden
              aria-label="Archivo zip de la skill"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) importZip.mutate(file);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              className="button"
              disabled={importZip.isPending}
              onClick={() => picker.current?.click()}
            >
              {importZip.isPending ? 'Importando…' : 'Importar zip'}
            </button>
            <Link className="button primary" to="nueva">
              Nueva skill
            </Link>
          </div>
        )}
      </div>
      {importZip.isError && (
        <p className="notice error" role="alert">
          {errorMessage(importZip.error)}
        </p>
      )}
      {list.isPending && <Loading label="Cargando skills…" />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data?.skills.length === 0 && <p className="empty">Todavía no hay skills.</p>}
      {list.data && list.data.skills.length > 0 && (
        <div className="card table-card">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Descripción</th>
                <th>Versión</th>
                <th>Agentes</th>
              </tr>
            </thead>
            <tbody>
              {list.data.skills.map((skill) => (
                <tr key={skill.id}>
                  <td>
                    <Link to={skill.id}>{skill.name}</Link>
                  </td>
                  <td className="wrap">{skill.description}</td>
                  <td>v{skill.latestVersion}</td>
                  <td>{skill.agentCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------- Editor ----------

interface DraftFile {
  path: string;
  sizeBytes: number;
  /** Contenido nuevo; si falta, el archivo se conserva tal cual de la versión vigente. */
  contentBase64?: string;
}

function SkillEditor(props: {
  initialMd: string;
  initialFiles: DraftFile[];
  disabled: boolean;
  pending: boolean;
  submitLabel: string;
  error: unknown;
  onSubmit: (request: SaveSkillRequest) => void;
}) {
  const [skillMd, setSkillMd] = useState(props.initialMd);
  const [files, setFiles] = useState(props.initialFiles);
  const [folder, setFolder] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const parsed = parseSkillMd(skillMd);

  async function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = [...(event.target.files ?? [])];
    event.target.value = '';
    const prefix = trimSlashes(folder.trim());
    const added: DraftFile[] = [];
    for (const file of picked) {
      const path = prefix === '' ? file.name : `${prefix}/${file.name}`;
      const problem = skillFilePathProblem(path);
      if (problem !== null) {
        setFileError(`"${path}": ${problem}`);
        return;
      }
      added.push({ path, sizeBytes: file.size, contentBase64: await fileToBase64(file) });
    }
    setFileError(null);
    setFiles((current) =>
      [...current.filter((file) => !added.some((item) => item.path === file.path)), ...added].sort(
        (a, b) => a.path.localeCompare(b.path),
      ),
    );
  }

  return (
    <form
      className="card stack"
      aria-label="Editor de la skill"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit({
          skillMd,
          files: files.map((file) =>
            file.contentBase64 === undefined
              ? { path: file.path }
              : { path: file.path, contentBase64: file.contentBase64 },
          ),
        });
      }}
    >
      <fieldset disabled={props.disabled} className="stack">
        <label>
          SKILL.md
          <textarea
            className="mono editor"
            rows={18}
            spellCheck={false}
            value={skillMd}
            onChange={(event) => {
              setSkillMd(event.target.value);
            }}
          />
        </label>
        {parsed.ok ? (
          <p className="muted">
            Frontmatter válido: <span className="mono">{parsed.name}</span>
          </p>
        ) : (
          <p className="notice error">{parsed.error}</p>
        )}

        <div className="stack">
          <h2>Archivos adjuntos</h2>
          {files.length === 0 ? (
            <p className="muted">Sin archivos adjuntos.</p>
          ) : (
            <ul className="plain-list">
              {files.map((file) => (
                <li key={file.path}>
                  <span>
                    <span className="mono">{file.path}</span>
                    <span className="muted">
                      {' '}
                      · {formatBytes(file.sizeBytes)}
                      {file.contentBase64 !== undefined && ' · por guardar'}
                    </span>
                  </span>
                  {!props.disabled && (
                    <button
                      type="button"
                      className="button quiet"
                      aria-label={`Quitar ${file.path}`}
                      onClick={() => {
                        setFiles((current) => current.filter((item) => item.path !== file.path));
                      }}
                    >
                      Quitar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!props.disabled && (
            <div className="inline-form">
              <label>
                Carpeta (opcional)
                <input
                  className="mono"
                  placeholder="scripts"
                  value={folder}
                  onChange={(event) => {
                    setFolder(event.target.value);
                  }}
                />
              </label>
              <label>
                Agregar archivos
                <input type="file" multiple onChange={(event) => void addFiles(event)} />
              </label>
            </div>
          )}
          {fileError !== null && <p className="notice error">{fileError}</p>}
        </div>

        {!props.disabled && (
          <div>
            <button type="submit" className="button primary" disabled={props.pending || !parsed.ok}>
              {props.pending ? 'Guardando…' : props.submitLabel}
            </button>
          </div>
        )}
      </fieldset>
      {props.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(props.error)}
        </p>
      )}
    </form>
  );
}

function NewSkill() {
  const scope = useProjectScope();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (body: SaveSkillRequest) =>
      apiRequest(scope.api('/skills'), { method: 'POST', body, schema: skillSaveResponseSchema }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: scope.key(...SKILLS_KEY) });
      await navigate(`../${result.skill.id}`);
    },
  });

  if (!canEdit) return <Message title="Sin permiso">Solo un administrador crea skills.</Message>;
  return (
    <section>
      <p>
        <Link to="..">← Skills</Link>
      </p>
      <h1>Nueva skill</h1>
      <p className="muted">El nombre sale del frontmatter y no se puede cambiar después.</p>
      <SkillEditor
        initialMd={TEMPLATE}
        initialFiles={[]}
        disabled={false}
        pending={create.isPending}
        submitLabel="Crear skill"
        error={create.error}
        onSubmit={create.mutate}
      />
    </section>
  );
}

// ---------- Detalle ----------

function SkillDetail() {
  const scope = useProjectScope();
  const { id = '' } = useParams();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const key = scope.key(...SKILLS_KEY, id);
  const detail = useQuery({
    queryKey: key,
    queryFn: () => apiRequest(scope.api(`/skills/${id}`), { schema: skillDetailResponseSchema }),
  });
  const reload = () => client.invalidateQueries({ queryKey: scope.key(...SKILLS_KEY) });

  const save = useMutation({
    mutationFn: (body: SaveSkillRequest) =>
      apiRequest(scope.api(`/skills/${id}/versions`), {
        method: 'POST',
        body,
        schema: skillSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  const restore = useMutation({
    mutationFn: (version: number) =>
      apiRequest(scope.api(`/skills/${id}/restore`), {
        method: 'POST',
        body: { version },
        schema: skillSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  const remove = useMutation({
    mutationFn: () => apiRequest(scope.api(`/skills/${id}`), { method: 'DELETE' }),
    onSuccess: async () => {
      client.removeQueries({ queryKey: key });
      await client.invalidateQueries({ queryKey: scope.key(...SKILLS_KEY), exact: true });
      await navigate('..');
    },
  });

  if (detail.isPending) return <Loading label="Cargando skill…" rows={4} />;
  if (detail.isError) {
    return <Message title="No se pudo abrir la skill">{errorMessage(detail.error)}</Message>;
  }
  const { skill, current, versions, agents } = detail.data;

  return (
    <section className="stack">
      <p>
        <Link to="..">← Skills</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>
            {skill.name} <span className="badge">v{current.version}</span>
          </h1>
          <p className="muted">{skill.description}</p>
        </div>
        <div className="toolbar">
          <a className="button" href={scope.api(`/skills/${id}/export`)} download>
            Exportar zip
          </a>
          {canEdit && (
            <button
              type="button"
              className="button danger"
              disabled={remove.isPending}
              onClick={() => {
                if (window.confirm(`¿Borrar la skill ${skill.name} y todas sus versiones?`)) {
                  remove.mutate();
                }
              }}
            >
              Borrar
            </button>
          )}
        </div>
      </div>
      {remove.isError && (
        <p className="notice error" role="alert">
          {errorMessage(remove.error)}
        </p>
      )}

      <Tabs
        label="Secciones de la skill"
        tabs={[
          {
            id: 'contenido',
            label: 'Contenido',
            content: (
              <>
                {' '}
                <SkillEditor
                  key={current.id}
                  initialMd={current.skillMd}
                  initialFiles={current.files.map((file) => ({
                    path: file.path,
                    sizeBytes: file.sizeBytes,
                  }))}
                  disabled={!canEdit}
                  pending={save.isPending}
                  submitLabel="Guardar como versión nueva"
                  error={save.error}
                  onSubmit={save.mutate}
                />
                {save.isSuccess && (
                  <p className="notice" role="status">
                    Guardada la versión {save.data.version}.
                  </p>
                )}
              </>
            ),
          },
          {
            id: 'historial',
            label: 'Historial',
            content: (
              <>
                {' '}
                <div className="card stack">
                  <h2>Historial</h2>
                  {restore.isError && (
                    <p className="notice error" role="alert">
                      {errorMessage(restore.error)}
                    </p>
                  )}
                  <table>
                    <thead>
                      <tr>
                        <th>Versión</th>
                        <th>Fecha</th>
                        <th>Autor</th>
                        <th>Adjuntos</th>
                        <th aria-label="Acciones" />
                      </tr>
                    </thead>
                    <tbody>
                      {versions.map((version) => (
                        <tr key={version.id}>
                          <td>
                            v{version.version}
                            {version.version === current.version && (
                              <span className="muted"> (vigente)</span>
                            )}
                          </td>
                          <td>{formatDate(version.createdAt)}</td>
                          <td>{version.createdByEmail ?? '—'}</td>
                          <td>{version.fileCount}</td>
                          <td className="actions">
                            <a
                              className="button quiet"
                              href={scope.api(`/skills/${id}/export?version=${version.version}`)}
                              download
                            >
                              Exportar
                            </a>
                            {canEdit && version.version !== current.version && (
                              <button
                                type="button"
                                className="button quiet"
                                disabled={restore.isPending}
                                onClick={() => {
                                  restore.mutate(version.version);
                                }}
                              >
                                Restaurar
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {versions.length > 1 && <VersionCompare skillId={id} versions={versions} />}
                </div>
              </>
            ),
          },
          {
            id: 'agentes',
            label: 'Agentes que la usan',
            content: (
              <>
                {' '}
                <div className="card stack">
                  <h2>Agentes que la usan</h2>
                  {agents.length === 0 ? (
                    <p className="muted">Ningún agente la tiene asignada en su versión vigente.</p>
                  ) : (
                    <ul className="plain-list">
                      {agents.map((agent) => (
                        <li key={agent.agentId}>
                          <span>
                            {agent.agentName}{' '}
                            <span className="muted">(versión {agent.agentVersion})</span>
                          </span>
                          <span className="badge">
                            {agent.pinnedVersion === null
                              ? 'la última'
                              : `fijada en v${agent.pinnedVersion}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            ),
          },
        ]}
      />
    </section>
  );
}

function VersionCompare(props: { skillId: string; versions: SkillDetailResponse['versions'] }) {
  const scope = useProjectScope();
  const numbers = props.versions.map((version) => version.version);
  const [from, setFrom] = useState(numbers[1] ?? 1);
  const [to, setTo] = useState(numbers[0] ?? 1);
  const load = (version: number) => ({
    queryKey: scope.key(...SKILLS_KEY, props.skillId, 'version', version),
    queryFn: () =>
      apiRequest(scope.api(`/skills/${props.skillId}/versions/${version}`), {
        schema: skillVersionContentSchema,
      }),
    staleTime: Infinity, // una versión no cambia nunca
  });
  const before = useQuery(load(from));
  const after = useQuery(load(to));
  const select = (value: number, onChange: (value: number) => void, label: string) => (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      >
        {numbers.map((number) => (
          <option key={number} value={number}>
            v{number}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="stack">
      <h2>Comparar versiones</h2>
      <div className="inline-form">
        {select(from, setFrom, 'De')}
        {select(to, setTo, 'A')}
      </div>
      {(before.isError || after.isError) && (
        <p className="notice error" role="alert">
          {errorMessage(before.error ?? after.error)}
        </p>
      )}
      {before.data && after.data && <VersionDiff before={before.data} after={after.data} />}
    </div>
  );
}

function VersionDiff({
  before,
  after,
}: {
  before: SkillVersionContent;
  after: SkillVersionContent;
}) {
  if (before.version === after.version) {
    return <p className="muted">Elige dos versiones distintas.</p>;
  }
  const paths = [...new Set([...before.files, ...after.files].map((file) => file.path))].sort(
    compareText,
  );
  const fileChanges = paths.flatMap((path) => {
    const old = before.files.find((file) => file.path === path);
    const next = after.files.find((file) => file.path === path);
    if (old?.sha256 !== undefined && old.sha256 === next?.sha256) return [];
    const status = !old ? 'agregado' : !next ? 'quitado' : 'modificado';
    // Se muestra como texto solo si ninguno de los dos lados es binario.
    const binary = old?.text === null || next?.text === null;
    return [{ path, status, old, next, showText: !binary }];
  });
  const mdLines = diffLines(before.skillMd, after.skillMd);

  return (
    <div className="stack">
      <h3>SKILL.md</h3>
      {hasChanges(mdLines) ? <DiffBlock lines={mdLines} /> : <p className="muted">Sin cambios.</p>}
      <h3>Archivos adjuntos</h3>
      {fileChanges.length === 0 && <p className="muted">Sin cambios.</p>}
      {fileChanges.map((change) => (
        <div key={change.path} className="stack">
          <p>
            <span className="mono">{change.path}</span>{' '}
            <span className="badge">{change.status}</span>
          </p>
          {change.showText ? (
            <DiffBlock lines={diffLines(change.old?.text ?? '', change.next?.text ?? '')} />
          ) : (
            <p className="muted">
              Archivo binario: {formatBytes(change.old?.sizeBytes ?? 0)} →{' '}
              {formatBytes(change.next?.sizeBytes ?? 0)}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export function DiffBlock({ lines }: { lines: ReturnType<typeof diffLines> }) {
  return (
    <pre className="diff" aria-label="Diferencias">
      {lines.map((line, index) => (
        <span key={index} className={`diff-${line.kind}`}>
          {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
          {line.text}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

import {
  USER_ROLES,
  projectMemberListResponseSchema,
  projectMemberResponseSchema,
  type AddProjectMemberRequest,
  type ProjectMemberView,
  type UserRole,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { apiRequest, errorMessage } from '../api.js';
import { Empty, Loading } from '../Loading.js';
import { useProjectScope } from '../project.js';
import { refreshSession, useCurrentUser } from '../session.js';

/** Qué puede hacer cada rol, dicho en una línea junto al selector. */
export const ROLE_HINTS: Record<UserRole, string> = {
  admin: 'configura agentes, skills, flujos, secretos, Slack y miembros',
  operador: 'lanza, cancela y relanza ejecuciones y flujos',
  lector: 'solo consulta',
};

/**
 * Miembros del proyecto actual: quién entra y con qué rol. La ve y la usa el admin del proyecto
 * (un superadmin cuenta como tal). Las cuentas las crea un superadmin en Usuarios; aquí se suma
 * a alguien que ya tiene cuenta, por su correo exacto: un admin de proyecto no ve el directorio.
 */
export function MembersPage() {
  const scope = useProjectScope();
  const members = useQuery({
    queryKey: scope.key('members'),
    queryFn: () => apiRequest(scope.api('/members'), { schema: projectMemberListResponseSchema }),
  });

  return (
    <section className="stack">
      <div>
        <h1>Miembros</h1>
        <p className="muted">
          Quién entra a <span className="mono">{scope.name}</span> y con qué rol. El rol vale solo
          en este proyecto: la misma persona puede tener otro en otro proyecto. Cada cambio queda en
          el registro de auditoría del proyecto.
        </p>
      </div>

      <AddMemberForm />

      {members.isPending && <Loading label="Cargando miembros…" />}
      {members.isError && (
        <p className="notice error" role="alert">
          {errorMessage(members.error)}
        </p>
      )}
      {members.data &&
        (members.data.members.length === 0 ? (
          <Empty title="Este proyecto todavía no tiene miembros">
            Solo un superadmin entra a él. Agrega a la primera persona con el formulario de arriba.
          </Empty>
        ) : (
          <MembersTable members={members.data.members} />
        ))}
    </section>
  );
}

function MembersTable({ members }: { members: ProjectMemberView[] }) {
  const scope = useProjectScope();
  const me = useCurrentUser();
  const client = useQueryClient();
  /** Si el cambio es sobre uno mismo, el selector y la navegación dependen de la sesión. */
  const settle = async (userId: string) => {
    await client.invalidateQueries({ queryKey: scope.key('members') });
    if (userId === me.id) await refreshSession(client);
  };
  const change = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: UserRole }) =>
      apiRequest(scope.api(`/members/${userId}`), {
        method: 'PUT',
        body: { role },
        schema: projectMemberResponseSchema,
      }),
    onSettled: (_data, _error, { userId }) => settle(userId),
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      apiRequest(scope.api(`/members/${userId}`), { method: 'DELETE' }),
    onSettled: (_data, _error, userId) => settle(userId),
  });
  const busyId = change.isPending
    ? change.variables.userId
    : remove.isPending
      ? remove.variables
      : undefined;
  const error = change.error ?? remove.error;
  const admins = members.filter((member) => member.role === 'admin').length;

  return (
    <>
      {error != null && (
        <p className="notice error" role="alert">
          {errorMessage(error)}
        </p>
      )}
      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>Correo</th>
              <th>Nombre</th>
              <th>Rol en este proyecto</th>
              <th>Cuenta</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              // La API es quien lo impide (409); aquí solo se evita ofrecerlo.
              const lastAdmin = member.role === 'admin' && admins === 1;
              return (
                <tr key={member.userId} className={member.active ? undefined : 'inactive'}>
                  <td>
                    {member.email}
                    {member.userId === me.id && <span className="muted"> (tú)</span>}
                  </td>
                  <td>{member.name}</td>
                  <td>
                    <select
                      aria-label={`Rol de ${member.email}`}
                      value={member.role}
                      disabled={busyId === member.userId || lastAdmin}
                      title={lastAdmin ? 'Es el último admin del proyecto' : undefined}
                      onChange={(event) => {
                        change.mutate({
                          userId: member.userId,
                          role: event.target.value as UserRole,
                        });
                      }}
                    >
                      {USER_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                    {lastAdmin && <small className="muted"> último admin</small>}
                  </td>
                  <td>
                    <span className={`badge ${member.active ? 'ok' : 'off'}`}>
                      {member.active ? 'activa' : 'desactivada'}
                    </span>
                  </td>
                  <td className="actions">
                    <button
                      type="button"
                      className="button quiet"
                      disabled={busyId === member.userId || lastAdmin}
                      title={lastAdmin ? 'Nombra a otro admin antes de quitarlo' : undefined}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `¿Quitar a ${member.email} de ${scope.name}? Dejará de ver el proyecto en el acto.`,
                          )
                        ) {
                          return;
                        }
                        remove.mutate(member.userId);
                      }}
                    >
                      Quitar
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

const EMPTY_FORM: AddProjectMemberRequest = { email: '', role: 'lector' };

function AddMemberForm() {
  const scope = useProjectScope();
  const client = useQueryClient();
  const [form, setForm] = useState(EMPTY_FORM);
  const add = useMutation({
    mutationFn: (body: AddProjectMemberRequest) =>
      apiRequest(scope.api('/members'), {
        method: 'POST',
        body,
        schema: projectMemberResponseSchema,
      }),
    onSuccess: () => {
      setForm(EMPTY_FORM);
      return client.invalidateQueries({ queryKey: scope.key('members') });
    },
  });

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    add.mutate(form);
  }

  return (
    <form className="card form-row" onSubmit={submit} aria-label="Agregar miembro">
      <h2>Agregar a alguien</h2>
      <label>
        Correo de su cuenta
        <input
          type="email"
          required
          autoComplete="off"
          placeholder="persona@ejemplo.com"
          value={form.email}
          onChange={(event) => {
            setForm((current) => ({ ...current, email: event.target.value }));
          }}
        />
        <small className="muted">
          El correo exacto de una cuenta que ya existe. Las cuentas las crea un superadmin.
        </small>
      </label>
      <label>
        Rol
        <select
          value={form.role}
          onChange={(event) => {
            setForm((current) => ({ ...current, role: event.target.value as UserRole }));
          }}
        >
          {USER_ROLES.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
        </select>
        <small className="muted">{ROLE_HINTS[form.role]}.</small>
      </label>
      <button type="submit" className="button primary" disabled={add.isPending}>
        {add.isPending ? 'Agregando…' : 'Agregar'}
      </button>
      {add.isError && (
        <p className="notice error" role="alert">
          {errorMessage(add.error)}
        </p>
      )}
      {add.isSuccess && (
        <p className="notice" role="status">
          {add.data.member.email} ya es {add.data.member.role} de este proyecto.
        </p>
      )}
    </form>
  );
}

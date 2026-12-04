import {
  PASSWORD_MIN_LENGTH,
  USER_ROLES,
  userListResponseSchema,
  userResponseSchema,
  type CreateUserRequest,
  type UpdateUserRequest,
  type User,
  type UserRole,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { Loading } from '../Loading.js';
import { apiRequest, errorMessage } from '../api.js';
import { useCurrentUser } from '../session.js';

const USERS_KEY = ['users'] as const;

export function UsersPage() {
  const users = useQuery({
    queryKey: USERS_KEY,
    queryFn: () => apiRequest('/api/users', { schema: userListResponseSchema }),
  });

  return (
    <section>
      <h1>Usuarios</h1>
      <p className="muted">
        Quién puede entrar al panel y con qué rol. Cada cambio queda en el registro de auditoría.
      </p>

      <CreateUserForm />

      {users.isPending && <Loading label="Cargando usuarios…" />}
      {users.isError && (
        <p className="notice error" role="alert">
          {errorMessage(users.error)}
        </p>
      )}
      {users.data && <UsersTable users={users.data.users} />}
    </section>
  );
}

function UsersTable({ users }: { users: User[] }) {
  const me = useCurrentUser();
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: ({ id, change }: { id: string; change: UpdateUserRequest }) =>
      apiRequest(`/api/users/${id}`, { method: 'PATCH', body: change, schema: userResponseSchema }),
    onSettled: () => client.invalidateQueries({ queryKey: USERS_KEY }),
  });
  const busyId = update.isPending ? update.variables.id : undefined;

  return (
    <>
      {update.isError && (
        <p className="notice error" role="alert">
          {errorMessage(update.error)}
        </p>
      )}
      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>Correo</th>
              <th>Nombre</th>
              <th>Rol</th>
              <th>Estado</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className={user.active ? undefined : 'inactive'}>
                <td>
                  {user.email}
                  {user.id === me.id && <span className="muted"> (tú)</span>}
                </td>
                <td>{user.name}</td>
                <td>
                  <select
                    aria-label={`Rol de ${user.email}`}
                    value={user.role}
                    disabled={busyId === user.id}
                    onChange={(event) => {
                      update.mutate({
                        id: user.id,
                        change: { role: event.target.value as UserRole },
                      });
                    }}
                  >
                    {USER_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <span className={`badge ${user.active ? 'ok' : 'off'}`}>
                    {user.active ? 'activo' : 'inactivo'}
                  </span>
                </td>
                <td className="actions">
                  <button
                    type="button"
                    className="button quiet"
                    disabled={busyId === user.id}
                    onClick={() => {
                      if (
                        user.active &&
                        !window.confirm(`¿Desactivar a ${user.email}? Se cerrarán sus sesiones.`)
                      ) {
                        return;
                      }
                      update.mutate({ id: user.id, change: { active: !user.active } });
                    }}
                  >
                    {user.active ? 'Desactivar' : 'Activar'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const EMPTY_FORM: CreateUserRequest = { email: '', name: '', password: '', role: 'lector' };

function CreateUserForm() {
  const client = useQueryClient();
  const [form, setForm] = useState(EMPTY_FORM);
  const create = useMutation({
    mutationFn: (body: CreateUserRequest) =>
      apiRequest('/api/users', { method: 'POST', body, schema: userResponseSchema }),
    onSuccess: () => {
      setForm(EMPTY_FORM);
      return client.invalidateQueries({ queryKey: USERS_KEY });
    },
  });

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    create.mutate(form);
  }

  const set = (field: keyof CreateUserRequest) => (value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  return (
    <form className="card form-row" onSubmit={submit} aria-label="Nuevo usuario">
      <h2>Nuevo usuario</h2>
      <label>
        Correo
        <input
          type="email"
          required
          autoComplete="off"
          value={form.email}
          onChange={(event) => {
            set('email')(event.target.value);
          }}
        />
      </label>
      <label>
        Nombre
        <input
          type="text"
          autoComplete="off"
          value={form.name}
          onChange={(event) => {
            set('name')(event.target.value);
          }}
        />
      </label>
      <label>
        Contraseña
        <input
          type="password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          autoComplete="new-password"
          value={form.password}
          onChange={(event) => {
            set('password')(event.target.value);
          }}
        />
        <small className="muted">Mínimo {PASSWORD_MIN_LENGTH} caracteres.</small>
      </label>
      <label>
        Rol
        <select
          value={form.role}
          onChange={(event) => {
            set('role')(event.target.value);
          }}
        >
          {USER_ROLES.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button primary" disabled={create.isPending}>
        {create.isPending ? 'Creando…' : 'Crear usuario'}
      </button>
      {create.isError && (
        <p className="notice error" role="alert">
          {errorMessage(create.error)}
        </p>
      )}
      {create.isSuccess && (
        <p className="notice" role="status">
          Usuario {create.data.user.email} creado.
        </p>
      )}
    </form>
  );
}

import {
  PASSWORD_MIN_LENGTH,
  userListResponseSchema,
  userResponseSchema,
  type CreateUserRequest,
  type ResetPasswordRequest,
  type UpdateUserRequest,
  type User,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type SyntheticEvent } from 'react';
import { Icon } from '../icons.js';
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
        Quién puede entrar al panel. Un superadmin crea proyectos y usuarios y entra como admin a
        todos los proyectos; los demás ven solo los proyectos de los que son miembros, con el rol
        que tengan en cada uno. Cada cambio queda en el registro de auditoría.
      </p>
      <p className="notice with-icon" role="note">
        <Icon name="info" />
        <span>
          Una cuenta nueva no pertenece a ningún proyecto.{' '}
          <span className="muted">
            Después de crearla, agrégala con su correo en la pantalla Miembros de cada proyecto que
            deba ver (la tienes en el menú del proyecto; también la usa su admin).
          </span>
        </span>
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
  const [resettingId, setResettingId] = useState<string | undefined>();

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
              <th>Superadmin</th>
              <th>Estado</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <Fragment key={user.id}>
                <tr className={user.active ? undefined : 'inactive'}>
                  <td>
                    {user.email}
                    {user.id === me.id && <span className="muted"> (tú)</span>}
                  </td>
                  <td>{user.name}</td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Superadmin: ${user.email}`}
                      checked={user.isSuperadmin}
                      disabled={busyId === user.id}
                      onChange={(event) => {
                        update.mutate({
                          id: user.id,
                          change: { isSuperadmin: event.target.checked },
                        });
                      }}
                    />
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
                    </button>{' '}
                    <button
                      type="button"
                      className="button quiet"
                      aria-expanded={resettingId === user.id}
                      onClick={() => {
                        setResettingId(resettingId === user.id ? undefined : user.id);
                      }}
                    >
                      Restablecer contraseña
                    </button>
                  </td>
                </tr>
                {resettingId === user.id && (
                  <tr key={`${user.id}-reset`}>
                    <td colSpan={5}>
                      <ResetPasswordForm
                        key={user.id}
                        user={user}
                        onDone={() => {
                          setResettingId(undefined);
                        }}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ResetPasswordForm({ user, onDone }: { user: User; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const reset = useMutation({
    mutationFn: (body: ResetPasswordRequest) =>
      apiRequest(`/api/users/${user.id}/password`, { method: 'PUT', body }),
    onSuccess: () => {
      setPassword('');
      onDone();
    },
  });

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    if (
      !window.confirm(
        `¿Restablecer la contraseña de ${user.email}? Se cerrarán sus sesiones abiertas.`,
      )
    ) {
      return;
    }
    reset.mutate({ password });
  }

  return (
    <form
      className="form-row"
      onSubmit={submit}
      aria-label={`Restablecer contraseña de ${user.email}`}
    >
      <label>
        Contraseña nueva
        <input
          type="password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          autoComplete="new-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
          }}
        />
        <small className="muted">Mínimo {PASSWORD_MIN_LENGTH} caracteres.</small>
      </label>
      <button type="submit" className="button primary" disabled={reset.isPending}>
        {reset.isPending ? 'Guardando…' : 'Guardar contraseña'}
      </button>
      <button type="button" className="button quiet" onClick={onDone}>
        Cancelar
      </button>
      {reset.isError && (
        <p className="notice error" role="alert">
          {errorMessage(reset.error)}
        </p>
      )}
    </form>
  );
}

const EMPTY_FORM: CreateUserRequest = { email: '', name: '', password: '', isSuperadmin: false };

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

  const set = (field: 'email' | 'name' | 'password') => (value: string) => {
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
        <input
          type="checkbox"
          checked={form.isSuperadmin === true}
          onChange={(event) => {
            setForm((current) => ({ ...current, isSuperadmin: event.target.checked }));
          }}
        />{' '}
        Superadmin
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

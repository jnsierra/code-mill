import { useState, type SyntheticEvent } from 'react';
import { Logo } from './Logo.js';
import { errorMessage } from './api.js';
import { useLogin, useSessionNotice } from './session.js';

export function LoginPage() {
  const login = useLogin();
  const notice = useSessionNotice();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    login.mutate({ email, password });
  }

  return (
    <div className="login">
      <form className="card login-card" onSubmit={submit}>
        <h1 className="brand-title">
          <Logo size={36} />
          code-mill
        </h1>
        <p className="muted">Inicia sesión para entrar al panel.</p>

        {notice === 'expired' && !login.isError && (
          <p className="notice" role="status">
            Tu sesión terminó. Inicia sesión de nuevo.
          </p>
        )}
        {login.isError && (
          <p className="notice error" role="alert">
            {errorMessage(login.error)}
          </p>
        )}

        <label>
          Correo
          <input
            type="email"
            name="email"
            autoComplete="username"
            required
            autoFocus
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        </label>
        <label>
          Contraseña
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
          />
        </label>
        <button type="submit" className="button primary" disabled={login.isPending}>
          {login.isPending ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}

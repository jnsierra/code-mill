import { useState, type SyntheticEvent } from 'react';
import { Icon } from './icons.js';
import { Logo, MillOutline } from './Logo.js';
import { errorMessage } from './api.js';
import { useLogin, useSessionNotice } from './session.js';
import { Pill } from './StatusBadge.js';
import { ThemeSwitch } from './ThemeSwitch.js';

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
      <aside className="login-brand">
        <MillOutline size={520} className="watermark" />
        <p className="brand">
          <Logo size={40} />
          <span>code-mill</span>
        </p>
        <div className="login-pitch">
          <h2>Pides en Slack. El molino trabaja en tu repo.</h2>
          <div className="login-example">
            <div className="mono">
              <span className="mention">@agente-question</span> ¿qué hace este repo?
            </div>
            <div>
              <Pill tone="done" icon="check">
                Terminada
              </Pill>
              respondió en el hilo
            </div>
          </div>
        </div>
        <p className="login-foot">Claude Code y Codex en sandboxes aislados.</p>
      </aside>
      <main className="login-main">
        <header>
          <ThemeSwitch />
        </header>
        <div className="login-center">
          <form className="card login-card" onSubmit={submit}>
            <div>
              <h1>Iniciar sesión</h1>
              <p className="muted">Inicia sesión para entrar al panel.</p>
            </div>

            {notice === 'expired' && !login.isError && (
              <p className="notice warn" role="status">
                Tu sesión terminó. Inicia sesión de nuevo.
              </p>
            )}
            {login.isError && (
              <p className="notice error with-icon" role="alert">
                <Icon name="alert" />
                <span>{errorMessage(login.error)}</span>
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
        <p className="login-foot muted">code-mill · panel de administración</p>
      </main>
    </div>
  );
}

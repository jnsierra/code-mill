import { useSyncExternalStore } from 'react';

/** `system` no fija nada: manda la preferencia del sistema operativo. */
export type ThemeChoice = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'code-mill-theme';

/** Lo que eligió la persona en este navegador. Sin almacenamiento disponible, `system`. */
export function readTheme(): ThemeChoice {
  try {
    const stored = globalThis.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

/** Pone o quita `data-theme` en <html>; `tokens.css` hace el resto. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
}

const listeners = new Set<() => void>();

export function setTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') globalThis.localStorage.removeItem(THEME_STORAGE_KEY);
    else globalThis.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Sin almacenamiento (modo privado estricto) el tema vale solo para esta página.
  }
  applyTheme(choice);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tema elegido y cómo cambiarlo. `index.html` ya lo aplicó antes de pintar. */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const choice = useSyncExternalStore(subscribe, readTheme, () => 'system' as const);
  return [choice, setTheme];
}

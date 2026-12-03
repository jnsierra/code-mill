import { useQuery } from '@tanstack/react-query';
import { fetchHealth } from './health.js';

export function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth, refetchInterval: 5000 });

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', margin: '4rem auto', maxWidth: '32rem' }}>
      <h1>code-mill</h1>
      <p>Panel de administración. Todavía no hay nada que administrar.</p>
      <p>
        Servidor: <strong>{serverLabel(health.isPending, health.isError)}</strong>
        <br />
        Base de datos: <strong>{databaseLabel(health.data?.db)}</strong>
      </p>
    </main>
  );
}

function serverLabel(isPending: boolean, isError: boolean): string {
  if (isPending) return 'comprobando…';
  return isError ? 'sin respuesta' : 'en línea';
}

function databaseLabel(db: 'up' | 'down' | undefined): string {
  if (db === undefined) return 'desconocida';
  return db === 'up' ? 'conectada' : 'sin conexión';
}

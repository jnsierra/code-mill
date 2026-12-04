import { MillOutline } from './Logo.js';

/** Esqueleto con forma de tabla mientras llegan los datos; el texto es para lectores de pantalla. */
export function Loading({ label = 'Cargando…', rows = 3 }: { label?: string; rows?: number }) {
  const widths = ['40%', '55%', '35%', '48%', '30%'];
  return (
    <div className="card skeleton" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton-row" aria-hidden="true">
          <span style={{ width: widths[index % widths.length] }} />
          <span style={{ width: '18%' }} />
        </div>
      ))}
    </div>
  );
}

/** Estado vacío: las aspas quietas, un título y una explicación. */
export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="empty">
      <MillOutline />
      <strong>{title}</strong>
      {children !== undefined && <span>{children}</span>}
    </div>
  );
}

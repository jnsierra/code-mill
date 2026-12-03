import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router';

export interface TabItem {
  /** Va en la URL (`?tab=`), para que la pestaña abierta sobreviva a recargar y a compartir. */
  id: string;
  label: string;
  content: ReactNode;
}

/**
 * Pestañas de una pantalla de detalle. Todas quedan montadas y solo se oculta la que no se ve:
 * así un formulario a medio editar no se pierde al cambiar de pestaña.
 */
export function Tabs({ tabs, label }: { tabs: TabItem[]; label: string }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const active = tabs.find((tab) => tab.id === requested) ?? tabs[0];
  if (!active) return null;

  return (
    <div className="stack">
      <div className="tabs" role="tablist" aria-label={label}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={tab.id === active.id}
            aria-controls={`panel-${tab.id}`}
            className="tab"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.set('tab', tab.id);
              setParams(next, { replace: true });
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`panel-${tab.id}`}
          aria-labelledby={`tab-${tab.id}`}
          className="stack"
          hidden={tab.id !== active.id}
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}

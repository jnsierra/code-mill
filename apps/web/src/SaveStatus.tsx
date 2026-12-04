import { errorMessage } from './api.js';
import { Icon } from './icons.js';

/** Lo que pasó con el último guardado de un formulario. */
export type SaveResult = { kind: 'saved'; text: string } | { kind: 'error'; error: unknown } | null;

/**
 * El letrero de guardado, junto al botón que guarda: «Guardando…», lo guardado o el error que
 * devolvió la API. Con icono y texto (no solo color) y siempre montado como región viva, para que
 * el lector de pantalla anuncie el cambio. Quien guarda guarda el resultado fuera del formulario
 * si este se vuelve a montar al recargar (los que llevan `key` con `updatedAt`).
 */
export function SaveStatus({ pending, result }: { pending: boolean; result: SaveResult }) {
  let content = null;
  let tone = '';
  if (pending) {
    content = <span>Guardando…</span>;
    tone = ' pending';
  } else if (result?.kind === 'saved') {
    content = (
      <>
        <Icon name="check-circle" size={15} strokeWidth={2.3} />
        <span>{result.text}</span>
      </>
    );
    tone = ' saved';
  } else if (result?.kind === 'error') {
    content = (
      <>
        <Icon name="x-circle" size={15} strokeWidth={2.3} />
        <span>
          No se guardó: <span>{errorMessage(result.error)}</span>
        </span>
      </>
    );
    tone = ' error';
  }
  return (
    <span className={`save-status${tone}`} role="status" aria-live="polite" aria-atomic="true">
      {content}
    </span>
  );
}

/** Lo que dice un `SaveStatus` después de un `useMutation`, para guardarlo fuera de él. */
export function saveResultOf(
  mutation: { isSuccess: boolean; isError: boolean; error: unknown },
  savedText: string,
): SaveResult {
  if (mutation.isSuccess) return { kind: 'saved', text: savedText };
  if (mutation.isError) return { kind: 'error', error: mutation.error };
  return null;
}

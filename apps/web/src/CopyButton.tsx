import { useState } from 'react';

/** Copia `text` al portapapeles y lo avisa un momento en el propio botón. */
export function CopyButton(props: { text: string; label?: string; className?: string }) {
  const { text, label = 'Copiar', className = 'button' } = props;
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          // El aviso dura un momento y el botón vuelve a servir para copiar otra vez.
          setCopied(true);
          window.setTimeout(() => {
            setCopied(false);
          }, 2000);
        });
      }}
    >
      {copied ? 'Copiado ✓' : label}
    </button>
  );
}

const BLADE = 'M16 16 13.400 5.600Q16 4.400 18.600 5.600Z';
const TURNS = [0, 90, 180, 270];

/**
 * Marca del panel: las aspas de un molino. El mismo dibujo está en `public/logo.svg`, que es el
 * icono de la pestaña. Con `spinning` las aspas giran: solo cuando hay algo en curso.
 */
export function Logo({ size = 28, spinning = false }: { size?: number; spinning?: boolean }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#2747D8" />
      <g className={spinning ? 'spin' : undefined}>
        <g fill="#fff" transform="rotate(18 16 16)">
          {TURNS.map((turn) => (
            <path key={turn} d={BLADE} transform={`rotate(${turn} 16 16)`} />
          ))}
        </g>
      </g>
      <circle cx="16" cy="16" r="2.400" fill="#2747D8" stroke="#fff" strokeWidth="1.400" />
    </svg>
  );
}

/** Las aspas solas, en trazo: marca de agua y estados vacíos. */
export function MillOutline({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={size > 100 ? 0.35 : 1.6}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform="rotate(18 16 16)">
        {TURNS.map((turn) => (
          <path key={turn} d={BLADE} transform={`rotate(${turn} 16 16)`} />
        ))}
      </g>
    </svg>
  );
}

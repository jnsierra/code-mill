import type { Engine } from '@code-mill/core';

/*
 * Los logos de los motores, dibujados aquí: el panel no carga imágenes de fuera. Toman el color
 * del texto (`currentColor`); el de Claude, además, su variable de `tokens.css`
 * (`--engine-claude`). Un logo nunca va solo: `EngineMark` lo pone junto al nombre del motor.
 */

export const ENGINE_LABELS: Record<Engine, string> = {
  claude: 'Claude',
  codex: 'Codex',
};

/** El destello de Claude: doce rayos de largos distintos. */
const CLAUDE_SPARK =
  'M12.6 13.4L22.4 14.0L23.3 13.4L22.6 12.5L12.9 10.8ZM11.9 13.5L18.3 17.6L19.3 17.5L19.2 16.4L13.4 11.4ZM11.1 13.2L15.2 21.5L16.2 21.9L16.6 20.9L13.5 12.2ZM10.6 12.6L10.3 19.5L11.0 20.3L11.8 19.6L13.2 12.9ZM10.5 11.9L5.2 19.9L5.3 20.9L6.4 20.8L12.6 13.4ZM10.8 11.1L3.6 14.8L3.2 15.8L4.2 16.1L11.8 13.5ZM11.4 10.6L2.6 10.1L1.7 10.8L2.4 11.6L11.1 13.2ZM12.1 10.5L6.2 6.7L5.2 6.9L5.3 7.9L10.6 12.6ZM12.9 10.8L8.4 1.8L7.5 1.4L7.1 2.4L10.5 11.8ZM13.4 11.4L13.7 3.9L13.1 3.1L12.2 3.8L10.8 11.1ZM13.5 12.1L18.5 4.6L18.3 3.6L17.3 3.7L11.4 10.6ZM13.2 12.9L19.7 9.5L20.0 8.6L19.1 8.2L12.2 10.5Z';

/** La flor de OpenAI: seis eslabones girados de a 60°, que se cruzan en un hexágono. */
const OPENAI_LINKS = [0, 60, 120, 180, 240, 300];

/** Solo el logo, decorativo (`aria-hidden`): el nombre lo pone quien lo usa. */
export function EngineLogo({ engine, size = 16 }: { engine: Engine; size?: number }) {
  if (engine === 'claude') {
    return (
      <svg
        className="engine-logo claude"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d={CLAUDE_SPARK} fill="currentColor" />
        <circle cx="12" cy="12" r="2" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg
      className="engine-logo openai"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      aria-hidden="true"
    >
      {OPENAI_LINKS.map((angle) => (
        <rect
          key={angle}
          x="8.1"
          y="2"
          width="6.8"
          height="12"
          rx="3.4"
          transform={`rotate(${angle} 12 12)`}
        />
      ))}
    </svg>
  );
}

/** El logo del motor con su nombre al lado. */
export function EngineMark({ engine, size = 14 }: { engine: Engine; size?: number }) {
  return (
    <span className="engine-mark">
      <EngineLogo engine={engine} size={size} />
      {ENGINE_LABELS[engine]}
    </span>
  );
}

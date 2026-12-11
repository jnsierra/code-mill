/*
 * Iconos del panel: trazos de 24 × 24 del sistema visual. Son decorativos (van siempre junto a
 * un texto o dentro de un control con `aria-label`), por eso llevan `aria-hidden`.
 */

const CIRCLE = 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z';

const PATHS = {
  // Navegación
  tablero: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  ejecuciones: 'M7 5l12 7-12 7z',
  agentes:
    'M8 8h8a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3zM12 8V4M9.5 13.5v.5M14.5 13.5v.5',
  flujos: 'M4 4h6v5H4zM14 15h6v5h-6zM14 4h6v5h-6zM10 6.500h4M7 9v5.500a3 3 0 0 0 3 3h4',
  skills: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  proyectos:
    'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  runners: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  secretos: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  usuarios:
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21a6 6 0 0 1 12 0M16 3.500a4 4 0 0 1 0 7.500M21 21a6 6 0 0 0-4-5.600',
  miembros:
    'M12 10a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM5.500 20a6.500 6.500 0 0 1 13 0M19 7v6M16 10h6',
  ajustes: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4',
  // Estados de una ejecución
  clock: `${CIRCLE}M12 7v5l3 2`,
  box: 'M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10',
  mill: 'M12 12 10.300 4.600Q12 3.800 13.700 4.600ZM12 12l7.400-1.700q.800 1.700 0 3.400ZM12 12l1.700 7.400q-1.700.800-3.400 0ZM12 12l-7.400 1.700q-.800-1.700 0-3.400Z',
  'check-circle': `${CIRCLE}M8 12.500l2.800 2.800L16 9.500`,
  'x-circle': `${CIRCLE}M9 9l6 6M15 9l-6 6`,
  'slash-circle': `${CIRCLE}M5.600 5.600l12.800 12.800`,
  hourglass: 'M6 3h12M6 21h12M7 3v3l5 6-5 6v3M17 3v3l-5 6 5 6v3',
  // Origen
  slack: 'M9 3 7 21M17 3l-2 18M4 8.500h17M3 15.500h17',
  monitor: 'M3 4h18v12H3zM8 20h8M12 16v4',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
  // Tipos de evento
  server: 'M4 4h16v6H4zM4 14h16v6H4z',
  message: 'M4 5h16v11H9l-5 4z',
  tool: 'M14.700 6.300a4 4 0 0 0-5.400 5.400L4 17l3 3 5.300-5.300a4 4 0 0 0 5.400-5.400l-2.500 2.500-2.400-.600-.600-2.400z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  // Avisos y acciones
  info: `${CIRCLE}M12 11v5M12 7.500v.500`,
  alert: `M12 8v5M12 16.500v.500${CIRCLE}`,
  pause: 'M10 5v14M14 5v14',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  plus: 'M12 5v14M5 12h14',
  arc: 'M21 12a9 9 0 1 1-6.200-8.600',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  relaunch: 'M4 12a8 8 0 0 1 14-5.300L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.300L4 15M4 20v-5h5',
  stop: 'M6 6h12v12H6z',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.600 5.600 4.200 4.200M19.800 19.800l-1.400-1.400M5.600 18.400l-1.400 1.400M19.800 4.200l-1.400 1.400M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  moon: 'M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500z',
  back: 'M15 6l-6 6 6 6',
  // Tipos de paso de un flujo (el Agente usa `agentes`)
  condicion: 'M12 3l9 9-9 9-9-9z',
  pregunta: `${CIRCLE}M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.800.400-1 1-1 1.700M12 16.500v.500`,
  revision:
    'M2 12s3.500-7 10-7 10 7 10 7-3.500 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  grabacion: 'M3 7h12v10H3zM15 10.500l6-3.500v10l-6-3.500',
  entrega: 'M21 3 10 14M21 3l-7 18-4-7-7-4z',
  // Inicio y fin de un flujo
  inicio: 'M8 5v14l11-7z',
  fin: 'M7 7h10v10H7z',
  // Vuelta de una Revisión
  vuelta: 'M4 12a8 8 0 0 1 14-5.300L20 9M20 4v5h-5',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon(props: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  /** Gira despacio: se usa solo para "algo está en curso". */
  spin?: boolean;
  className?: string;
}) {
  const { name, size = 16, strokeWidth = 2, spin = false, className } = props;
  return (
    <svg
      className={['icon', spin ? 'spin' : '', className ?? ''].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

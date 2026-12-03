/** Marca del panel: las aspas de un molino. El archivo es también el icono de la pestaña. */
export function Logo({ size = 28 }: { size?: number }) {
  return <img src="/logo.svg" alt="" width={size} height={size} className="logo" />;
}

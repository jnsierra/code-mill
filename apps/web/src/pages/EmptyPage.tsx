/** Página vacía: la pantalla ya tiene ruta y control de rol; su contenido llega en otra fase. */
export function EmptyPage({ title }: { title: string }) {
  return (
    <section>
      <h1>{title}</h1>
      <p className="empty">Esta pantalla todavía no tiene contenido.</p>
    </section>
  );
}

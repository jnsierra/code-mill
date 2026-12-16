# G4 — Camino feliz primero y MD para la IA local

Pedido del 16 dic 2026: que «Qué probar» se centre primero en el camino feliz y que se pueda exportar un MD para que la IA local del usuario haga la prueba en compañía.

## Qué cambió

- **Esquema** (`core/src/flow-test-guide.ts`): cada paso lleva `fase` (`feliz` por defecto o `alterno`) y la guía `preparacion: { local, nube }`. Las guías ya guardadas siguen valiendo: todo cuenta como camino feliz y sin preparación.
- **MD** (`buildTestGuideMarkdown`, puro, sin LLM ni servidor): escenario `local` (levantar todo en el equipo) o `nube` (desplegar el branch completo en el ambiente de la nube y no probar hasta confirmarlo). Los rechazos y límites (fase 2) solo entran si se piden. La numeración es la de la guía, igual que el panel y el feedback. Si la guía no trae preparación del escenario, el MD le dice a la IA que pregunte; no se inventa.
- **Panel**: bloque «Probar con tu IA local» (escenario, casilla de fase 2, Copiar MD, Descargar .md); los pasos se agrupan en camino feliz y, plegado, rechazos y límites. El marcado y el feedback al analista no cambiaron.
- **Agente y skill** `guia-de-pruebas` / `guiar-pruebas`: camino feliz primero y `preparacion` leída de pipelines, scripts y README.

## Falta

- Guardar la nueva versión de la skill y del agente en los proyectos que ya existen (los seeds solo entran en proyectos nuevos).
- Probar con el agente real que deduce bien el despliegue a la nube (DA-55).

# Fase 8. Ejecuciones en el panel

## Objetivo

Lanzar, observar en vivo y controlar ejecuciones desde el panel.

## Requisitos previos

Fase 7 terminada.

## Tareas

- [ ] Flujo de eventos por SSE por ejecución, con reanudación desde el último evento recibido.
- [ ] Pantalla Ejecuciones: lista con filtros por agente, proyecto, estado, origen y fecha.
- [ ] Detalle: línea de tiempo de eventos en vivo, versión del agente y de las skills usadas, duración, costo, artefactos descargables.
- [ ] "Nueva ejecución" (agente, proyecto, instrucción), cancelar y relanzar.
- [ ] Tablero: ejecuciones activas, cola, estado de runners, costo del día.
- [ ] Ajustes: concurrencia máxima y pausa general.
- [ ] Permisos: `operador` lanza y cancela; `lector` solo consulta.

## Fuera de alcance

Slack. Métricas históricas avanzadas.

## Criterio de terminado

Se lanza una ejecución desde el panel, el log avanza en vivo, cancelar elimina el sandbox, y con la pausa general activa las nuevas quedan en cola.

## Cómo verificar

Prueba de API del flujo SSE con reanudación. Recorrido manual con un runner real, incluido recargar la página a mitad de una ejecución.

## Notas de cierre

_Pendiente._

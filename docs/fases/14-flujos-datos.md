# Fase 14. Flujos como datos

## Objetivo

Que un flujo exista como dato versionado, con una definición validada, y que se pueda asignar a un agente. Todavía no se ejecuta.

## Requisitos previos

Fase 13. Leer "Modelo de datos" y "Tipos de paso" de la sección de flujos.

## Tareas

- [ ] Tablas `flows` y `flow_versions` y columna `agents.flow_id`, con sus esquemas Zod en `core` y su migración.
- [ ] `packages/core/src/flows.ts`: esquema de la definición con los seis tipos de paso y la configuración de cada uno, aunque el motor todavía no los ejecute.
- [ ] Validador en `core`, compartido por servidor y panel: pasos sin salida, bucles sin máximo, referencias a pasos o campos que no existen, dos pasos que escriben en paralelo, agentes inexistentes o inactivos. Devuelve una lista de problemas con el paso y el campo.
- [ ] `saveFlow`: única puerta para crear una versión; guardar sin cambios responde 409. Restaurar crea una versión nueva.
- [ ] Rutas: listar, ver, crear, versionar, restaurar, activar y desactivar (solo `admin` cambia), con auditoría `flow.*`. Asignar o quitar el flujo de un agente, con auditoría.
- [ ] Panel: sección "Flujos" en `PANEL_SECTIONS`, con lista, historial de versiones y un editor provisional de la definición como JSON, que muestra los problemas del validador. Selector de flujo en la pantalla del agente.
- [ ] Exportar e importar una definición como archivo JSON.

## Fuera de alcance

Ejecutar flujos. Editor por formulario y gráfico (fases 22 y 23). Cambios en Slack.

## Criterio de terminado

Desde el panel se crea un flujo con los seis tipos de paso, se edita (nueva versión), se restaura una anterior y se asigna a un agente. Una definición con cualquiera de los errores listados se rechaza con un mensaje que nombra el paso.

## Cómo verificar

Pruebas del validador en `core`, una por cada problema. Pruebas de API con `createTestContext`, incluidas las de acceso y auditoría. Recorrido en el panel en tema claro y oscuro.

## Notas de cierre

_Pendiente._

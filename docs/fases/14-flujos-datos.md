# Fase 14. Flujos como datos

## Objetivo

Que un flujo exista como dato versionado, con una definición validada, y que se pueda asignar a un agente. Todavía no se ejecuta.

## Requisitos previos

Fase 13. Leer "Modelo de datos" y "Tipos de paso" de la sección de flujos.

## Tareas

- [x] Tablas `flows` y `flow_versions` y columna `agents.flow_id`, con sus esquemas Zod en `core` y su migración.
- [x] `packages/core/src/flows.ts`: esquema de la definición con los seis tipos de paso y la configuración de cada uno, aunque el motor todavía no los ejecute.
- [x] Validador en `core`, compartido por servidor y panel: pasos sin salida, bucles sin máximo, referencias a pasos o campos que no existen, dos pasos que escriben en paralelo, agentes inexistentes o inactivos. Devuelve una lista de problemas con el paso y el campo.
- [x] `saveFlow`: única puerta para crear una versión; guardar sin cambios responde 409. Restaurar crea una versión nueva.
- [x] Rutas: listar, ver, crear, versionar, restaurar, activar y desactivar (solo `admin` cambia), con auditoría `flow.*`. Asignar o quitar el flujo de un agente, con auditoría.
- [x] Panel: sección "Flujos" en `PANEL_SECTIONS`, con lista, historial de versiones y un editor provisional de la definición como JSON, que muestra los problemas del validador. Selector de flujo en la pantalla del agente.
- [x] Exportar e importar una definición como archivo JSON.

## Fuera de alcance

Ejecutar flujos. Editor por formulario y gráfico (fases 22 y 23). Cambios en Slack.

## Criterio de terminado

Desde el panel se crea un flujo con los seis tipos de paso, se edita (nueva versión), se restaura una anterior y se asigna a un agente. Una definición con cualquiera de los errores listados se rechaza con un mensaje que nombra el paso.

## Cómo verificar

Pruebas del validador en `core`, una por cada problema. Pruebas de API con `createTestContext`, incluidas las de acceso y auditoría. Recorrido en el panel en tema claro y oscuro.

## Notas de cierre

**Estado: terminada, falta la prueba manual** en el panel, en tema claro y oscuro (pasos al final). `pnpm lint`, `pnpm typecheck`, `pnpm test` (753 pruebas) y `pnpm build` pasan. No se tocó el runner, el driver ni los adaptadores, así que `pnpm test:sbx` no hacía falta y no se corrió.

Los flujos **todavía no se ejecutan**. Un agente con flujo asignado sigue lanzando ejecuciones sueltas, desde el panel y desde Slack. La pantalla Flujos y el selector del agente lo dicen.

### Qué quedó hecho y dónde

- **`packages/core/src/flows.ts`** (nuevo): esquemas Zod de la definición y de los seis tipos de paso, `validateFlowDefinition`, `describeFlowProblem`, `sameFlowDefinition`, `parseFlowFile`, `flowStepTargets`, `flowStepOutputFields`, `flowTextReferences`, y las constantes `FLOW_LIMITS`, `FLOW_STEP_TYPES`, `FLOW_STEP_TYPE_LABELS` y `FLOW_PROBLEM_CODES`.
- **Base**: migración `0005_flujos`. Tablas `flows` y `flow_versions` y columna `agents.flow_id`. Esquemas `flowSchema` y `flowVersionSchema` en `entities.ts`, comprobados contra las tablas en `core-sync.ts`.
- **Servidor**: `saveFlow` en `apps/server/src/flows/definitions.ts` y las rutas en `apps/server/src/routes/flows.ts`:

  | Ruta | Acceso | Auditoría |
  |---|---|---|
  | `GET /api/flows`, `GET /api/flows/:id`, `GET /api/flows/:id/versions/:version`, `GET /api/flows/:id/export[?version=]` | `lector` | — |
  | `POST /api/flows` | `admin` | `flow.create` |
  | `POST /api/flows/:id/versions` | `admin` | `flow.update` |
  | `POST /api/flows/:id/restore` | `admin` | `flow.restore` |
  | `PATCH /api/flows/:id` (nombre, descripción, activo) | `admin` | `flow.settings`, `flow.activate`, `flow.deactivate` |
  | `PATCH /api/agents/:id` con `flowId` | `admin` | `agent.flow_assign`, `agent.flow_unassign` |

- **Panel**: sección "Flujos" (`apps/web/src/pages/FlowsPage.tsx`) con lista, alta, editor JSON con los problemas del validador y un resumen de pasos, ajustes, agentes que lo tienen, historial con restaurar, exportar y comparar. Selector "Flujo" en la pestaña "Ajustes y Slack" del agente y columna "Flujo" en la lista de agentes. Icono `flujos`.
- **Pruebas nuevas**: `packages/core/src/flows.test.ts` (38, una o más por cada problema), `apps/server/src/flows.test.ts` (32: versionado, 409, restaurar, cada rechazo con el nombre del paso, exportar, asignar, acceso de los tres roles y sin sesión, CSRF y auditoría), restricciones de la base en `constraints.test.ts`, y el panel en `App.test.tsx`.
- `docs/arquitectura.md` y `CLAUDE.md` quedaron actualizados. `AGENTS.md` es un enlace a `CLAUDE.md`.

### Decisiones

El diseño decía qué debía detectar el validador y que la definición era "una lista de pasos con `key`, `type`, `config`, insumos y a dónde sigue". Lo demás se decidió aquí. **Todo es reversible mientras no haya flujos guardados que importen; conviene que la persona dueña lo lea antes de la fase 15**, sobre todo los puntos 1 a 5.

1. **La definición es `{ steps: [...] }` y el flujo arranca por el primer paso.** Un objeto y no una lista suelta, para poder agregar después datos del flujo entero (tope de costo, tiempo máximo) sin cambiar de forma.
2. **`next` es una lista.** Varios destinos se abren en paralelo; ninguno, el flujo termina. Un paso al que llegan varios caminos espera a todos los que se hayan abierto. La fase 15 tiene que implementar esa espera: el validador de escrituras en paralelo la da por hecha.
3. **Los agentes se citan por nombre**, no por id. Motivo: exportar, importar y `seeds/` (fase 24). Costo: renombrar o desactivar un agente deja inválido un flujo ya guardado. No se bloquea el cambio en el agente; el detalle del flujo devuelve `problems` y la pantalla lo avisa. La fase 15 debe volver a validar al crear la ejecución del flujo.
4. **Qué es "un paso sin salida".** Una Condición sin ramas, una rama sin destino y una Pregunta que no sigue a nada. Agente, Revisión, Grabación y Entrega sí pueden cerrar el flujo: el criterio de la fase 15 pide un flujo que termina en un paso Agente. Una Condición sin `otherwise` es válida; si ninguna rama coincide, el paso falla al ejecutarse.
5. **Qué es "un bucle sin máximo".** Cualquier ciclo de flechas, y una Revisión sin `maxRounds`. La vuelta de una Revisión no se dibuja con `next`: sale de `config.reviews`.
6. **Problema extra, no pedido: pasos a los que no llega ningún camino** (`unreachable`). Es el espejo del paso sin salida.
7. **"Dos pasos que escriben en paralelo"**: dos pasos que escriben, abiertos desde un mismo `next` y sin camino entre ellos. Las ramas de una Condición no cuentan. Una Revisión cuenta como escritura si su autor escribe.
8. **Una referencia debe apuntar a un paso que corre antes.** No se exige que corra en todos los caminos: si queda en una rama que no se tomó, el dato faltará al ejecutar. La fase 15 decide qué hace entonces.
9. **Salidas fijas**: la Pregunta deja `respuesta`; la Revisión, `veredicto` (`aprobado` u `observaciones`) y `observaciones`. Están en `core` para que una Condición pueda referirse a ellas desde ya.
10. **Esquema de salida** de un paso Agente: `{ type: 'object', properties, required }`, con campos `string` (con `enum` opcional), `number`, `integer`, `boolean` y `array` de esos. Es JSON Schema de verdad, por si la fase 15 quiere pasárselo a los motores.
11. **La prueba de una Grabación** es un nombre fijo o la referencia a un campo de una salida anterior (el validador del flujo de Ayuda decide qué prueba recorre lo pedido). El nombre fijo no admite `..`, ni empezar por `-` o `/`. La comprobación de que el archivo existe sigue siendo del runner (regla 1).
12. **Los objetos son estrictos**: una clave que no existe es un problema, para que un error de tecleo en el JSON no pase callado.
13. **Los errores de forma salen por el mismo validador**, con el paso y el campo, en vez de como un `ZodError` suelto. Sus textos son los de Zod, en inglés, salvo los que se escribieron a mano.
14. **El rechazo es un 400 con texto**, que nombra hasta cinco problemas ("Paso "x" (campo): …") y cuenta el resto. No se agregó un campo `problems` a `ApiError`: el panel valida antes con la misma función.
15. **Nombre, descripción y activo no se versionan** (`PATCH`), como en los agentes. El nombre se puede cambiar: los agentes apuntan al flujo por id.
16. **No hay ruta para borrar un flujo.** La base tampoco deja borrar uno asignado (`restrict`).
17. **Un flujo inactivo no se puede asignar**, pero desactivarlo no lo quita de los agentes que ya lo tenían. Qué hace un agente con un flujo inactivo es de las fases 15 y 16.
18. **Guardar sin cambios** compara las definiciones ya normalizadas, sin importar el orden de las claves ni si faltan los valores por defecto.
19. **Importar es del panel**: lee el archivo, lo pone en el editor y se guarda por las rutas normales, así que la persona ve los problemas antes y la auditoría es `flow.create` o `flow.update`. Acepta el archivo de "Exportar" o una definición suelta. Exportar sí es una ruta.
20. **Sin ruta para validar**: sería un `POST` al alcance de un lector, que la prueba de acceso prohíbe. El panel valida con `core` y la lista de agentes.

### Desvíos del plan

- **El panel no tiene pruebas de interacción** (escribir en el editor, importar un archivo, pulsar Guardar): las pruebas de `apps/web` usan `renderToString`. Se probó lo que se pinta y la función `checkDraft`. Lo demás es la prueba manual.
- **No se agregó nada a `secrets.test.ts`**: las rutas de flujos no devuelven secretos ni datos derivados.
- **`config.reviews` debe ser un paso Agente anterior, pero no se exige que escriba.** Eso lo pide la fase 18 y allí queda.
- No se agregaron flujos a `seeds/` (fase 24) ni se tocó `seed.ts`.

### Lo que la fase siguiente necesita saber

- `saveFlow` vive en `flows/definitions.ts`. `flows/service.ts` queda libre para los estados de la ejecución, como dice el diseño.
- `flow_versions` ya tiene el índice único `(flow_id, id)` para la clave foránea compuesta de `flow_runs`.
- La definición guardada ya trae los valores por defecto; aun así, léela con `flowDefinitionSchema` antes de usarla, por si el esquema ganó campos. Un campo nuevo necesita valor por defecto o ser opcional: las versiones viejas no se reescriben.
- Para recorrer el grafo: `flowStepTargets(step)` da los destinos agrupados (un grupo = se abren a la vez) y `flowStepOutputFields(step)` los campos de su salida.
- Falta en `core` la función que valida un `salida.json` contra el `output` de un paso. El esquema es JSON Schema, pero a propósito pequeño: se puede validar a mano.
- Las referencias `{{paso.campo}}` solo están validadas; nadie las reemplaza todavía. `flowTextReferences` las encuentra. Al reemplazarlas, el valor entra como dato.
- El motor debe rechazar con un error claro los tipos que aún no ejecuta. El validador ya los acepta todos.
- La definición no tiene tope de costo ni tiempo máximo del flujo. Si la fase 15 los pone ahí, son campos opcionales junto a `steps`.
- Quitar los avisos "todavía no se ejecutan" de `FlowsPage.tsx` (lista) y `AgentsPage.tsx` (selector) cuando dejen de ser ciertos, y sus pruebas en `App.test.tsx`.
- La lista de agentes ya trae `flowName` y el detalle `agent.flow`: "Nueva ejecución" puede saber si el agente tiene flujo.

### Prueba manual pendiente

Hace falta el panel con el código nuevo y una sesión de `admin`.

1. Levantar: `docker compose up -d --build` (aplica la migración `0005_flujos` al arrancar), o `docker compose stop app`, `pnpm db:migrate` y `pnpm dev`.
2. En la barra lateral debe aparecer **Flujos**, entre Agentes y Skills, con su icono. Abrirla: lista vacía y el aviso de que todavía no se ejecutan.
3. **Nuevo flujo.** Nombre `flujo-prueba`. Pegar en el editor una definición con los seis tipos de paso; sirve la de `sixTypes()` en `apps/server/src/flows.test.ts`, cambiando `clasificador`, `desarrollador` y `revisor` por agentes que existan. Debe decir "Definición válida: 8 pasos" y mostrar la tabla de pasos. **Crear flujo.**
4. **Errores.** En la pestaña Definición, provocar cada uno y comprobar que aparece con el nombre del paso y que "Guardar como versión nueva" se apaga: borrar una llave (JSON inválido); poner un agente que no existe; uno inactivo; un `next` hacia un paso que no existe; quitar `maxRounds` de la revisión; hacer que `entregar-branch` siga hacia `clasificar` (bucle); cambiar `field` de la condición por uno que no existe; quitar `branches` de la condición (sin salida); y agregar a `clasificar` un `next` con dos pasos Agente nuevos, los dos con `"repoAccess": "write"` (escritura en paralelo).
5. **Editar.** Cambiar algo válido y guardar: debe decir "Guardada la versión 2". Sin tocar nada más, el botón queda apagado con "Sin cambios respecto a la versión vigente".
6. **Historial.** Deben verse v2 y v1. "Comparar versiones" muestra la diferencia. **Restaurar** v1: aparece v3 con el contenido de v1.
7. **Exportar e importar.** "Exportar JSON" descarga `flujo-prueba-v3.json`. En **Nuevo flujo**, "Importar JSON" con ese archivo: llena el editor, el nombre y la descripción. Cambiar el nombre y crear.
8. **Ajustes y agentes.** Cambiar la descripción; desactivar y volver a activar el flujo.
9. **Asignar.** En Agentes → un agente → "Ajustes y Slack": elegir el flujo en "Flujo" y guardar. La lista de agentes lo muestra en la columna "Flujo" y el flujo lo lista en "Agentes que lo tienen asignado". Un flujo desactivado no aparece para elegir. Volver a "(sin flujo)" y guardar.
10. Con una sesión de `lector` u `operador`: se ven la lista y el detalle, se puede exportar, y no hay botones para crear, guardar, restaurar, desactivar ni importar.
11. Repetir un vistazo a la lista, al editor con problemas y al historial **en tema oscuro**: los problemas deben leerse bien sobre su fondo.
12. Opcional: lanzar una ejecución con el agente que tiene flujo asignado y comprobar que sigue siendo una ejecución suelta normal.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Los flujos de las pruebas se crearon y asignaron por la API, y el validador no les encontró problemas. **Sigue pendiente** recorrer en el panel el editor, cada error del validador, el historial con restaurar y comparar, y exportar e importar.

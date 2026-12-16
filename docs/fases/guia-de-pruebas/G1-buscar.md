# G1 — Buscar la corrida

## Objetivo

Encontrar una ejecución de flujo escribiendo la clave del caso (`DA-69`), el branch (`code-mill/c69319a8`, con o sin el prefijo), el comienzo del id o parte del título del caso. Un mismo caso corre varias veces (DA-69 tiene cinco corridas): hay que poder quedarse con la última.

## Hecho

- `GET /api/p/:projectId/flow-runs` acepta `q` (hasta `FLOW_RUN_SEARCH_MAX`, 100) y `latestPerCase=true`; `status` y `flowId` ya existían. `q` busca sin distinguir mayúsculas en el pedido, el branch, el id (prefijo) y el campo `titulo` de la salida de algún paso; los comodines de `LIKE` que escriba la persona se escapan. `latestPerCase` compara el pedido sin espacios ni mayúsculas, dentro del proyecto. Todo, por `inProject`.
- `FlowRunSummary.caseTitle` (nullable): el `titulo` de la salida de algún paso (en `desarrollo-jira` lo deja `caso`). No depende del nombre del paso.
- Panel (`FlowRunList`): cuadro de búsqueda con espera de 300 ms, Estado, Flujo y «Solo la última de cada caso», todo en la dirección (`?q=…&estado=…&flujo=…&ultima=1`) para compartir el enlace. La tabla muestra el título bajo el pedido y el branch con «Copiar branch». La lógica está en `apps/web/src/lib/flow-run-search.ts`.
- Pruebas: `apps/server/src/flow-runs.test.ts` («buscar en la lista») y `apps/web/src/lib/flow-run-search.test.ts`.

## Fuera de alcance

La guía de pruebas (G2) y el feedback por paso (G3). Búsqueda en el contenido de las salidas o del branch.

## Notas de cierre

- La lista del panel cambió su clave de caché a `['flow-runs', 'list', <consulta>]`; `App.test.tsx` la siembra con `limit=100`.
- No se probó contra la base real: `app` en Docker corre código anterior; hay que reconstruirlo (`docker compose up -d --build`) para ver la búsqueda en el panel. No hay migración.

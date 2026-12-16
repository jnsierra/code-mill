# G2 — Guía de pruebas hecha por un agente

## Objetivo

Que de una corrida terminada salga una guía corta y concreta de lo que una persona debe probar en el branch antes de aceptarlo, armada por un agente que lee el caso y el código.

## Hecho

- **Core** (`packages/core/src/flow-test-guide.ts`): `testGuideSchema` (resumen, `antesDeEmpezar`, `pasos` con `id`, `sistema`, `titulo`, `hacer`, `esperado`, `datos`, y `noProbar`; topes en `FLOW_TEST_GUIDE_LIMITS`), el pedido (`buildTestGuideInstruction`), el material (`buildTestGuideMaterial`: del material del analista, solo `INDICE.md` y `ENTRADAS-Y-SALIDAS.md`, sin eventos, roles, skills ni artefactos de los pasos) y las marcas (`testGuideResultsSchema`, `markTestGuideStepRequestSchema`).
- **Agente de sistema `guia-de-pruebas`** (`FLOW_TEST_GUIDE_AGENT_NAME`; `seeds/agents/guia-de-pruebas/` y skill `guiar-pruebas` con `guia-ejemplo.json`). Lo crea `bootstrapProject` junto al mejorador y el analista (`SYSTEM_AGENT_NAMES`); 409 si falta o está inactivo. Claude, solo lectura, con el branch de la corrida (`workBranch`) solo si algún paso dejó un `push` en `pushed`.
- **Datos**: migración `0023_guia_de_pruebas`, tabla `flow_run_test_guides` (corrida, ejecución que la redacta —única—, archivos de entrada, `results` jsonb). Zod en `entities.ts`, sincronizado en `core-sync.ts`.
- **Rutas** (`apps/server/src/flows/test-guide.ts`): `POST /flow-runs/:id/test-guide` (`operador`), `GET` (`lector`, lee y valida `guia.json` en cada lectura) y `PUT /flow-runs/:id/test-guide/:guideId/steps/:stepId` (`operador`, una marca por llamada con la guía bloqueada; `resultado: null` la quita; «falló» exige nota). Auditadas sin los textos. Reutilizan `loadFeedbackRun` y `loadSecretValues` del analista (ahora exportadas).
- `loadRunInputFiles` (`flows/step-output.ts`) sirve también los archivos de `flow_run_test_guides.input_files`.
- Motor simulado: con `RUNNER_DRIVER=fake` deja `exampleTestGuide()` como `guia.json`.
- Pruebas: `flow-test-guide.test.ts` (servidor, 12), `flow-test-guide.test.ts` (core), `seed.test.ts`, `bootstrap.test.ts` e `isolation.test.ts` actualizados para el tercer agente de sistema.

## Fuera de alcance

Una guía inmediata sin IA, aplicar nada desde la guía, y guías de ejecuciones sueltas (solo de una corrida de flujo terminada).

## Notas de cierre

- El material reutiliza el del analista (ya sin secretos) en vez de uno propio: así no hay un segundo camino por el que un valor de secreto pueda llegar a un archivo.
- Un proyecto que ya existía recibe el agente y la skill al arrancar `app` (`bootstrapProjects`); uno con el agente renombrado o desactivado no.
- Falta la prueba real con `pnpm runner` y `sbx` sobre `code-mill/c69319a8` (gasta tokens): ver si los pasos que escribe el agente son concretos.

# Verificación determinista y banco de casos

Dos requerimientos que salieron de revisar cómo trabajan las fábricas internas más citadas (Stripe, Spotify, Ramp): lo que las distingue no es el modelo, es cómo comprueban el trabajo.

1. **Verificación.** Hoy lo único que juzga el trabajo de un agente es otro agente (el paso Revisión), y ya hubo un flujo que terminó "aprobado" sin hacer lo pedido. La fábrica pasa a ejecutar las pruebas del proyecto y a leer el CI antes de decir "terminado".
2. **Banco de casos.** Saber si una versión nueva de un flujo o de un agente es mejor es manual (bitácora de [`../../guias/mejora-de-flujos.md`](../../guias/mejora-de-flujos.md)). Las corridas reales se guardan como casos y una configuración nueva se compara contra la vigente.

El segundo va después porque usa la señal del primero.

## Decisiones (del usuario, 12 dic 2026)

1. Los repos de los proyectos están en **GitHub.com con Actions**: la fase V3 consulta `api.github.com`.
2. Se acepta un **token de API de solo lectura** (checks de un commit) en el host del runner, en un archivo 0600 como las llaves SSH. No viaja al plano de control ni entra al sandbox.
3. Cada caso de evaluación **sube su propio branch** `code-mill/<id>` (nunca el base): las vueltas de revisión y de verificación parten del branch remoto. Dispara los workflows del proyecto y deja branches que hoy nadie borra.

## Fases

Una por sesión. Rama `verificacion-evaluacion`.

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| V1 | [V1-comandos-de-verificacion.md](V1-comandos-de-verificacion.md) | Un paso que escribe declara comandos; el runner los corre antes del push y la salida del paso gana `verificacion` | Código terminado y probado (12 dic 2026); falta recorrerla en el panel y de punta a punta con un motor |
| V2 | — | El fallo vuelve al autor con un máximo de vueltas, conviviendo con la Revisión; formulario en el diseñador; `desarrollo-jira` con `verify` y `cierre` que lo lee | Pendiente. Necesita los comandos de prueba de cada sistema de hnba |
| V3 | — | Ejecución `ci-check`: el runner consulta los checks del commit subido y el flujo recibe `ci` | Pendiente |
| E1 | — | Corridas de origen `eval`: commit base fijo, sin hilo, y pasos con MCP, APIs, Pregunta y Grabación repetidos de la corrida de origen | Pendiente |
| E2 | — | Tablas, comprobaciones, servicio y rutas de casos y evaluaciones | Pendiente |
| E3 | — | Sección «Evaluación» del panel, «Guardar como caso» y tabla comparada | Pendiente |

## Lo que cada fase tiene que respetar

- **V2, convivencia con la Revisión.** La fila de reintento hereda el `input.review` de la fila que reintenta; `authorRoundFor` (`flows/service.ts`) pasa a devolver la **última** fila que coincide, no la primera; y la Revisión solo arranca su vuelta siguiente cuando esa fila terminó con la verificación resuelta (`paso`, o vueltas agotadas). Las vueltas de verificación se cuentan por tanda: filas con `input.verification` desde la última fila sin él. Con `no-ejecutado` no hay vuelta. `verify.maxRounds` nace en esta fase, con valor por defecto, porque las versiones guardadas no se reescriben. La salida de los comandos va dentro del pedido (`buildFlowStepInstruction`), recortada.
- **V2, datos.** La versión nueva de `desarrollo-jira` se monta sobre la vigente (v4), no sobre el borrador v5 de SonarQube; se guarda con `guardar-version.py`, se exporta a `flujo-desarrollo-jira/flujo.json` y deja entrada con predicciones en la bitácora.
- **V3.** `RUN_KINDS` gana `ci-check` y `runnerClaimRequestSchema.kinds` sube su máximo de 2 a 3; revisar los `check` de `runs` para un tipo sin agente y `constraints.test.ts`. No cuenta para el tope de sandboxes; 30 minutos y queda `vencido`; el flujo sigue en `running`. El host de la API es fijo en el runner, nunca un dato del plano de control. Un runner solo pide `ci-check` si alguna de sus cuentas tiene token. La regla 11 se amplía en `arquitectura.md`.
- **E1.** `runs.base_commit` se valida en `core` y otra vez en `RepoMirror.sync`, que solo lo usa si es ancestro de `origin/<base>`. Si la versión candidata renombra un paso repetido, le cambia la salida o agrega uno que no corrió en el origen, la evaluación se rechaza al crearla. Una Revisión que llega a `maxRounds` sin hilo toma "seguir" y lo anota: es un resultado del caso, no un error. A comprobar al empezar: que `loadStepInputFiles` sirva artefactos de la corrida de origen.
- **E2.** Rutas con `inProject`, `recordAudit` y sus casos en `access.test.ts`, `isolation.test.ts` y `secrets.test.ts`. Los casos corren de uno en uno, sin pasar el tope de costo de la evaluación.
- **Fuera de todo el trabajo:** tope de costo por ejecución (el flujo ya tiene `maxCostUsd`), abrir pull requests y promoción automática de una versión.

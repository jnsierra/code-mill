# Varios repos por proyecto y carpeta de referencia

Un proyecto real no es un repo: son tres o cuatro (Backend, Web, Móvil…), cada uno con su acceso. Este trabajo hace dos cosas:

1. **Varios repos por proyecto.** Cada repo tiene su URL, su branch base, sus barreras del push y su cuenta de git. Cada ejecución trabaja sobre uno.
2. **Carpeta de referencia.** El runner mantiene en el host una carpeta con los repos del proyecto (los de trabajo y los que son solo de referencia) y la monta de solo lectura en cada sandbox: el agente los consulta, no los modifica.

## Decisiones (del usuario, 12 dic 2026)

1. **Un repo por paso.** Una ejecución trabaja sobre un solo repo. Un flujo puede tocar varios y deja el branch `code-mill/<id>` en cada uno que escribió. No hay un sandbox con varios repos escribibles.
2. **Acceso por repo = perfil SSH del runner** (`RUNNER_GIT_ACCOUNTS`), como hasta ahora por proyecto. La base solo guarda el nombre del perfil. La regla 11 no cambia; no hay tokens https ni credenciales de git en el panel.
3. **Repo fijo por agente** (si no se elige, el principal del proyecto). Un paso de un flujo puede indicar otro.
4. **La carpeta de referencia la sincroniza el runner**, la reciben **todas** las ejecuciones de agente del proyecto y contiene **los repos de referencia y también los de trabajo**, cada uno en su branch base.

## Lo que hace barato el cambio

El trabajo del runner ya lleva un objeto `project` con los datos del repo, y `RepoMirror.dirFor` ya separa el espejo por URL y cuenta. Si el servidor llena `job.project.*` desde el repo elegido, **`RepoMirror.deliver` y `hooks/pre-push` (las dos barreras) no se tocan**.

## Fases

Las tres se hicieron el 12 dic 2026 en una sola sesión, por pedido del usuario. Lo que cada una dejó, sus desvíos y lo que falta probar están en sus «Notas de cierre».

| Fase | Archivo | Entrega | Estado |
|---|---|---|---|
| R1 | [R1-repos-del-proyecto.md](R1-repos-del-proyecto.md) | Tabla `project_repos`, migración 0020, rutas de repos y pestaña «Repos» | Terminada (12 dic 2026); 0020 sin aplicar a la base real (antes, un volcado); falta revisar el panel en el navegador |
| R2 | [R2-repo-por-ejecucion.md](R2-repo-por-ejecucion.md) | Cada ejecución en su repo: repo del agente, repo del paso, branch por repo | Código terminado (12 dic 2026); falta la prueba con un runner real y dos repos reales |
| R3 | [R3-carpeta-de-referencia.md](R3-carpeta-de-referencia.md) | Carpeta de referencia del host, sincronizada por el runner y montada de solo lectura | Código terminado y probado con `sbx` sin motor (12 dic 2026); falta definir `RUNNER_REFERENCE_DIR` y probar con repos reales |

## Lo verificado y lo que falta (12 dic 2026)

Verificado, sin tocar la base real ni Slack:

- `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` pasan.
- La migración 0020 sobre **una copia** de la base real: los 3 proyectos conservaron su repo como principal, con los mismos valores, y las 30 ejecuciones quedaron en el repo principal de su proyecto. La copia se borró.
- De punta a punta sobre **una base vacía** en otro puerto, con el servidor real y un runner simulado (`RUNNER_DRIVER=fake`): las migraciones desde cero y las semillas, alta de repos por la API, un agente con repo asignado, su ejecución en ese repo, los otros dos repos sincronizados en `RUNNER_REFERENCE_DIR/<proyecto>/` y el bloque del prompt. Todo lo de la prueba se borró.
- Con `sbx` de verdad, sin motor: los dos montajes de solo lectura a la vez, escribir falla, `git log` funciona en la copia y la copia se actualiza con el sandbox vivo.
- `pnpm test:sbx` completa, con los dos motores (`sbx` v0.55.0): 19 de 20 pasaron a la primera; «Codex usa una API externa con el marcador» agotó sus 5 minutos y, repetida sola, pasó. Las 2 de perfiles de IA se saltan sin sus credenciales. No quedó ningún sandbox `cm-`.

Falta, con el usuario:

1. **Volcado de la base y aplicar la 0020** (no tiene vuelta atrás): se aplica sola al reconstruir `app`.
2. Definir `RUNNER_REFERENCE_DIR` en `.env.runner` y reiniciar el runner (y `pnpm build` si se corre el compilado).
3. Dar de alta los repos de cada proyecto en la pestaña «Repos», con su cuenta de git, y asignar a cada agente su repo (o ponerlo en los pasos del flujo `desarrollo-jira`: Backend, Web y Móvil).
4. Revisar el panel en un navegador, en claro y en oscuro.
5. La prueba real: un flujo que escriba en dos repos con cuentas distintas, y un agente que consulte la carpeta de referencia.


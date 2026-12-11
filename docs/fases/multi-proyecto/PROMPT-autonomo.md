# Ejecución autónoma de las fases restantes de multi-proyecto

Instrucciones para una sesión que debe terminar M1 y hacer M2, M3, M4, M5 y M6 sin intervención, parando solo en las condiciones de abajo.

## Antes de empezar

1. Lee `CLAUDE.md`, `docs/fases/multi-proyecto/README.md` y las notas de cierre de la fase anterior antes de cada fase.
2. Trabajas en la rama `multi-proyecto` (créala desde `v0.1` si no existe). El árbol tiene cambios ajenos a esto (`CLAUDE.md`, `slack.test.ts`, `slack/handler.ts`, `docs/fases/README.md`, `core/src/slack.ts`, `seeds/skills/validar-desarrollo`, `docs/arquitectura.drawio`, `docs/fases/agente-refinador*`): **no los toques ni los incluyas en tus commits**. Si una fase necesita editar uno de ellos (por ejemplo `CLAUDE.md`), edita solo tus líneas y haz `git add -p`.
3. Un commit local por fase, solo con los archivos de la fase, con el mensaje en español y la atribución habitual. **Nunca `git push`.**

## Orden

M1 (cerrar) → M2 → M3 → M4 (parte de código) → M5 → M6 (parte de código). Cada fase la haces **en un subagente nuevo** (`Agent`, tipo `general-purpose`) con un encargo autocontenido: su archivo de fase, las notas de cierre de la anterior, las reglas de este documento y lo que debe devolver (qué hizo, qué verificó, qué quedó pendiente). Tú coordinas, compruebas el resultado tú mismo (paso "Compuerta") y pasas a la siguiente. Un solo subagente a la vez: las fases tocan los mismos archivos.

## Decisiones ya tomadas (no preguntar)

- **M1, `agente-fabric`: opción 1.** `agente-fabric` se queda en `ejemplo`. La migración desasigna su flujo `desarrollo-jira` y lo lista en el aviso del reparto; se relaja la clave compuesta que obliga a que el agente de cara de una corrida sea del proyecto de la corrida (la historia de la corrida de `hnba-digitalapp` no se reescribe). Documenta en las notas de cierre que `desarrollo-jira` necesita un agente de cara de `hnba-digitalapp` para lanzarse desde Slack, y que eso lo hace el usuario.
- Runners y ajustes de concurrencia y pausa siguen globales. API acotada bajo `/api/p/:projectId/...` y panel bajo `/p/:projectId/...`.
- No se cambia `runs.project_id` ni se borra historial.
- `MIGRATION_DEFAULT_PROJECT=hnba-digitalapp`.

## La base real

Es la base local de desarrollo de este Mac. Puedes aplicar la migración 0018 a ella **solo después de**: (1) `pg_dump` completo a un archivo fuera del repo (`~/code-mill-backups/pre-0018-<fecha>.sql`), (2) correrla antes sobre una copia nueva y comprobar el reparto impreso, (3) comprobar con SQL que no queda fila sin `project_id`. Si algo falla, restaura el volcado. Nunca borres el volcado.

## Compuerta al terminar cada fase

Todo esto en verde, ejecutado por ti, no solo reportado por el subagente:
- `pnpm lint`, `pnpm typecheck`, `pnpm test`.
- La sección "Criterio de terminado" de la fase.
- Notas de cierre llenas y el estado en `docs/fases/multi-proyecto/README.md`.
- `git status` sin archivos ajenos en el commit; sin sandboxes `cm-` (`sbx ls`) ni secretos de sandbox sobrantes (`sbx secret ls`); sin procesos ni bases temporales que hayas creado.

Si la compuerta falla: arregla en el mismo subagente o uno nuevo, hasta 3 intentos por fase. Si sigue fallando, para.

## Qué NO hacer nunca

- Tocar el login global de `sbx` (secretos `anthropic` y `openai`): nada de `sbx login`, `sbx secret set/rm` sin `--sandbox`, `sbx secret import`; `sbx secret rm` siempre con `--force`.
- Relajar una regla de `CLAUDE.md` en silencio, editar migraciones ya aplicadas (las 0000 a 0017 y, una vez aplicada, la 0018), usar `fetch` directo contra `/api` en el panel, poner un valor de secreto en un argumento, evento, log o artefacto.
- Publicar, hacer push, desplegar o escribir a servicios externos.

## Qué hacer en M4, M5 y M6 sin el usuario

- **M4**: implementa todo el código y las pruebas con `FakeSandboxDriver`. Las pruebas con `sbx` y credenciales reales (`pnpm test:sbx`, `claude setup-token`, API key de OpenAI, refresco de `command`) **no se hacen**: déjalas como lista en las notas de cierre bajo "Pendiente con el usuario" y marca la fase "Código terminado, falta prueba real".
- **M5**: verifica con las pruebas de `renderToString` y con `pnpm build`. Si puedes abrir el panel con un navegador disponible (herramienta de navegador), recorre los dos temas; si no, anótalo como pendiente.
- **M6**: haz todo menos la prueba manual con Slack real y dos credenciales de IA; esa queda en "Pendiente con el usuario".

## Cuándo parar y avisar

Para (sin seguir con la siguiente fase) solo si:
1. La compuerta falla tres veces.
2. Algo exige una decisión de producto no cubierta aquí (por ejemplo, una skill compartida entre dos proyectos, o una regla de `CLAUDE.md` que chocaría).
3. Una acción es destructiva o irreversible fuera de lo permitido arriba.
4. Necesitas una credencial o un acceso que no tienes.

Al parar, deja las notas de cierre parciales de la fase y di exactamente qué decisión necesitas, con tu recomendación.

## Entrega final

Cuando termines (o pares), responde con: tabla de fases con estado real (Terminada / Código terminado, falta prueba real / Bloqueada), commits creados, lo pendiente con el usuario en una lista corta, y el resultado de la última compuerta. Actualiza `docs/fases/multi-proyecto/README.md` y la memoria del proyecto (`multi-proyecto-plan.md`) con el estado.

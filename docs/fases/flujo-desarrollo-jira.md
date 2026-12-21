# Flujo de desarrollo a partir de un caso de Jira

Trabajo añadido, fuera de la numeración. Cubre la parte "Desarrollo" de la [fase 24](24-flujos-reales.md).

**Estado: en curso.** Diseño aprobado el 7 dic 2026. Va por fases propias (0 a 8, abajo), una por sesión. Diagrama del flujo: [flujo-desarrollo-jira.drawio](flujo-desarrollo-jira.drawio).

## Objetivo


Hoy `agente-refinador` deja un caso de Jira listo: descripción con alcance y criterios, `SPEC-<CLAVE>.md` adjunto, Componentes (`Web`, `Backend`, `Mobile`, `Integraciones Core`, `CI/CD`, `Infraestructura`) y una etiqueta `dificultad-*`. Falta el siguiente tramo: dar la clave del caso en Slack y que la fábrica lo desarrolle sola en un branch, con traza en Jira, revisión por Codex e informes de avance, y que al final entregue el branch para que la persona lo pruebe y haga merge donde quiera.

Decisiones ya tomadas con el usuario:
- Los orquestadores de hnba ganan un **modo autónomo** y conservan el interactivo.
- Backend: se crea la skill **`preparar-java`** (JDK 25 + Maven por ejecución).
- Informe de avance: **mensaje nuevo cada 5 minutos** en el hilo.
- `Infraestructura` y `CI/CD`: **subtarea para una persona**, el flujo desarrolla el resto.

## Lo que ya existe y se reutiliza

- **Branch único del flujo.** `createFlowRun` fija `code-mill/<id>`; nace del branch base del proyecto (`RepoMirror`, `apps/runner/src/repo-mirror.ts`), todos los pasos lo comparten, cada escritor hace push al terminar y la Entrega `kind: 'branch'` lo publica en el hilo. El punto 5e no necesita código.
- **Jira desde un agente padre.** El refinador ya escribe en Jira lanzando al subagente `jira-gestor` del proyecto con un servidor MCP llamado `atlassian` (así pasa el hook `solo-jira-gestor.sh`; la imagen trae `jq`). `jira-gestor` ya tiene `iniciar`, `terminar`, `comentar` y "uso directo".
- **Figma por API** (`leer-figma`, `FIGMA_TOKEN`) y el parámetro `sitio_jira`.
- **Padre que lanza una skill con la barra**: `seeds/agents/padre-orquestador-web/ROLE.md` (sin worktree, con commits, sin preguntar, `DECISIONES.md`).
- **Paso Revisión** con revisor de otro motor: el validador no mira el motor.
- **Condición por igualdad sobre un enumerado**, y unión de caminos excluyentes (el paso espera solo a los que se abrieron).

## Límites del motor que dan forma al flujo

- **No hay bucles**: no se puede abrir "un paso por subtarea". El orden de sistemas es fijo: **Backend → Web → Móvil** (el contrato primero). `Integraciones Core` va dentro de Backend (`/api-orquestador` cubre `services/`).
- **Un paso Agente no recibe `{{plantillas}}`**: los datos pasan como salida estructurada (`inputs.outputs`), sin objetos anidados.
- **MCP solo con Claude**: los revisores Codex no leen Jira; reciben el resumen del caso como insumo.
- **"Parar" termina el flujo como `succeeded`** con una Entrega de texto que dice qué falta. Se relanza con la misma clave cuando esté resuelto.
- Máximo 4 h por paso y 24 h por flujo (configurable).
- **La Revisión sí puede preguntar a una persona**: si tras `maxRounds` vueltas el revisor Codex sigue con observaciones, el motor pregunta en el hilo "seguir / cancelar" (24 h de plazo). Es el único punto del desarrollo donde interviene alguien. Primera versión: se deja así, con `maxRounds: 2`; "seguir" entrega el branch con las observaciones listadas como pendientes.
- **No hay "finally"**: si un paso falla, el flujo falla, `cierre` no corre y la subtarea queda "en curso" en Jira. El aviso de fallo sale en el hilo; el branch conserva lo ya subido.
- Verificado en el código: las ramas de una Condición son grupos distintos (`flowStepTargets`), así que dos autores excluyentes no disparan `parallel_write`; y la salida de un paso que no corrió llega como `null` (`selectFlowStepInputs`), no rompe al paso siguiente.

## El flujo `desarrollo-jira` (dato, asignado a `agente-fabric`)

Pedido en Slack: `@agente-fabric DA-62`.

| # | Paso | Tipo | Agente (motor) | Qué hace |
|---|---|---|---|---|
| 1 | `caso` | Agente, lectura | `dev-validador` (Claude) | Lee el caso y el SPEC. No escribe en Jira ni en el repo. Salida: `clave`, `titulo`, `claro` (si/no), `dudas[]`, `resumen`, `criterios[]`, `figma[]` |
| 2 | `caso-claro` | Condición | — | `claro = no` → Entrega "volver al refinador" con las dudas, y fin |
| 3 | `insumos` | Agente, lectura | `dev-validador` (Claude) | Contrasta caso + repo + Figma. Salida: `insumos` (completos/faltan), `faltantes[]`, `backend`/`web`/`movil` (no-aplica/facil/media/dificil), `infra` (si/no), `plan_backend`, `plan_web`, `plan_movil` |
| 4 | `insumos-ok` | Condición | — | `faltan` → Entrega con cada faltante: qué, dónde, y si se puede hacer con "Claude en Chrome" (consolas web: Auth0, Firebase, Jira, Figma, AWS). Fin |
| 5 | `subtareas` | Agente, lectura | `dev-jira` (Claude) | Vía `jira-gestor`: pasa el caso a "en curso", crea una subtarea por sistema en orden de ejecución (sin duplicar si ya existen) y la de infra/CI si aplica. Salida: `sub_backend`, `sub_web`, `sub_movil`, `sub_infra` |
| 6–8 | por sistema | Condición + Agente escribe + Revisión | ver abajo | |
| 9 | `cierre` | Agente, lectura | `dev-jira` (Claude) | Comenta en el caso: branch, qué se hizo por sistema, pendientes de una persona. No cierra el caso |
| 10 | `entrega` | Entrega `branch` | — | Branch, resumen y pendientes en el hilo |

Bloque por sistema (se repite para Backend, Web y Móvil; 7 pasos cada uno, total ≈ 31 de 50):

```
cond-<s>  (campo insumos.<s>)
 ├─ no-aplica → siguiente sistema
 └─ facil | media | dificil → iniciar-<s> (dev-jira: subtarea a "en curso")
      → nivel-<s> (Condición sobre el mismo campo)
          ├─ media | dificil → orq-<s>     (padre-orquestador-<s>, Claude, /…-orquestador en modo autónomo)
          │                     → rev-orq-<s>     (revisor-codex, maxRounds 2)
          └─ facil           → directo-<s> (dev-directo, Claude, sin orquestador)
                                → rev-directo-<s> (revisor-codex, maxRounds 2)
      ambas ramas → cerrar-<s> (dev-jira: subtarea a "hecho" con comentario) → siguiente sistema
```

- **Solo `dev-jira` escribe en Jira.** Los autores y el revisor no llevan MCP de Atlassian: el token con escritura nunca está en el sandbox donde corre el código del proyecto con permisos omitidos durante horas.
- La subtarea pasa a "hecho" **después** de la revisión de Codex.
- La dificultad es **por sistema** y la decide el paso `insumos` con los criterios de la skill `refinar-spec` (el refinador solo deja una global).
- Los revisores del proyecto (Claude: `security-reviewer`, `api-revisor-codigo`…) siguen corriendo dentro del orquestador; Codex es la segunda revisión, desde el flujo. El branch acumula los tres sistemas, así que el rol de `revisor-codex` acota la revisión a las rutas del sistema de su autor (`services/` y `contracts/`, `apps/web/`, `apps/mobile/`).
- **Insumos como archivos**: `caso` deja `SPEC-<CLAVE>.md` como artefacto e `insumos` deja la lectura de Figma (`FIGMA.md`, imágenes y recursos; desde el 8 dic 2026 con la skill `figma-desarrollo`, ver Notas de cierre); autores y revisor los reciben por `inputs.files` en `/home/agent/insumos/`. Un resumen en un campo de texto es poco para un orquestador.
- `faltantes` y las dudas van como **un campo de texto ya formateado** (≤ 3.000 caracteres): un arreglo en `{{…}}` sale unido con comas.
- `cierre` recibe las salidas de los autores (las de los que no corrieron llegan `null`) y lee `git log` del branch.

### Agentes y skills nuevos en code-mill (datos + `seeds/`)

| Agente | Motor | MCP / API | Skills |
|---|---|---|---|
| `dev-validador` | Claude opus | `atlassian` (escritura bloqueada), `figma` | `leer-figma`, nueva `validar-desarrollo` |
| `dev-jira` | Claude sonnet | `atlassian` con escritura (único) | nueva `traza-jira` |
| `padre-orquestador-api` / `-web` / `-movil` | Claude | sin MCP; `figma` en móvil y web | `preparar-node`, nueva `preparar-java` (api), `leer-figma` |
| `dev-directo` | Claude sonnet | sin MCP | `preparar-node`, `preparar-java` |
| `revisor-codex` | Codex | ninguno | `preparar-node`, `preparar-java` |

- `padre-orquestador-web` ya existe: se actualiza (activar modo autónomo, insumos en `/home/agent/insumos`). Los de api y móvil son copias con su barra.
- Nuevas skills: `preparar-java`, `validar-desarrollo` (criterios de claridad, insumos, dificultad por sistema, formato de faltantes), `traza-jira` (crear subtareas por sistema, transiciones, comentario final; siempre por `jira-gestor`).
- **Seeds**: `packages/db/src/seed.ts` no carga `mcpServers`, `externalApis` ni flujos (citan secretos por id de la base; por eso el refinador tampoco está en seeds). A `seeds/` van las skills y los agentes sin MCP (padres, `dev-directo`, `revisor-codex`), con su entrada en `seed.test.ts`; `dev-validador`, `dev-jira` y el flujo se crean en el panel y su configuración se deja escrita en `docs/fases/flujo-desarrollo-jira.md` (el flujo, como archivo exportado).
- Proyecto `hnba-digitalapp` (panel): agregar a la red `nodejs.org`, `repo.yarnpkg.com`, `registry.yarnpkg.com`, `registry.npmjs.org`, el host del JDK y `repo.maven.apache.org`. Runner con `RUNNER_SANDBOX_MEMORY=8g` para móvil.

## Cambios en `hnba-digitalapp` (punto 5a)

Archivos: `.claude/skills/{movil,web,api}-orquestador/SKILL.md`, `.claude/agents/{api-desarrollador,api-revisor-codigo,api-security-reviewer}.md`, `CLAUDE.md` raíz y anidados, `.specify/memory/constitution.md`.

Una sección **"Modo autónomo"** igual en las tres skills, que se activa solo cuando el encargo lo dice (lo pone el padre de code-mill):

- Cada ⏸ / `AskUserQuestion` → decide con el criterio que ya usa `docs/decisiones-autonomas.md` (Recomendado > seguridad > compatibilidad > convenciones > simplicidad), anota en `ESTADO.md` con `[REVISAR]` y sigue. `speckit-clarify`, `-specify`, `-checklist` y `-analyze`: toma la opción recomendada.
- Fase 0: **sin worktree ni rama nueva**; se trabaja en el branch activo. **Commit al cerrar cada fase**, sin push.
- No son suyas (van a "Pendiente de una persona", el bloque no se empieza): dependencias nuevas, contrato incompatible, acciones manuales en consolas (se anota cuáles sirven para Claude en Chrome).
- Jira: el caso ya viene leído en el encargo; el orquestador **no toca Jira** ni lanza `jira-gestor` (las subtareas son por sistema y las lleva el flujo).
- Figma: usa los archivos del encargo y la skill `leer-figma`, no el conector `mcp__claude_ai_Figma__*`, que en el sandbox no existe.
- **Reentrada**: si el encargo trae observaciones de un revisor, no se rehacen las fases: se lee `ESTADO.md` (ya en el branch), se corrigen solo las observaciones con el desarrollador del sistema, se corren las verificaciones y se hace commit. Cada vuelta de Revisión arranca un sandbox nuevo, así que sin esta regla el orquestador repetiría todo.
- `mvn25`: usar `JAVA_HOME` si ya está definido y solo si no `/usr/libexec/java_home` (hoy solo funciona en macOS).
- Constitución y `CLAUDE.md`: "cada fase requiere aprobación… salvo en modo autónomo".

**Ojo:** el sandbox clona el branch base, así que esto solo vale cuando esté en `feature/mvp-v1`, y un push ahí dispara los despliegues a dev. Se prepara en un branch aparte y lo integras tú.

## Código nuevo en code-mill: informe cada 5 minutos

Único cambio de código. Determinista, sin LLM en el plano de control.

- Migración: `flow_runs.slack_progress_at` (`packages/db/src/schema/`, `packages/core/src/entities.ts`, `pnpm db:generate`).
- Ajuste `slackProgressSeconds` (por defecto 300; 0 lo apaga) en `packages/core/src/runs-api.ts` y la pantalla de ajustes.
- `packages/core/src/slack.ts`: `buildFlowProgressText` — paso(s) en marcha con su nombre, tiempo del paso y del flujo, pasos terminados, costo acumulado, y la última actividad de la ejecución viva (último texto del agente de `run_events`, recortado y pasado por `escapeSlackText`).
- `apps/server/src/slack/notifier.ts`: `reportFlowProgress`, llamado desde `reportToSlack`. Solo flujos `running` con hilo; no en `waiting_answer`; reserva el turno con una actualización condicional de `slack_progress_at` para no duplicar.
- Pruebas en `apps/server/src/slack.test.ts` (Slack de mentira) y de `buildFlowProgressText` en `core`.
- `docs/arquitectura.md` ("Slack en la 0.1") y `CLAUDE.md`.

## Reglas que se tocan (se dicen, no se relajan en silencio)

- **Regla 5 / guía de MCP**: la guía recomienda token de Jira de solo lectura. Aquí el token escribe (el refinador ya lo hace al "publicar", con `executeWrite`). Bloquear herramientas por nombre no basta para acotarlo: lo acotan los alcances del token y dónde vive. Queda así: solo `dev-jira` lleva el servidor con escritura, en pasos cortos y de solo lectura del repo; `dev-validador` usa un token de solo lectura si se puede tener un segundo secreto; autores y revisores, sin Jira; Confluence y `executeDestructive` bloqueados siempre; el hook del proyecto sigue limitando la escritura a `jira-gestor`. En la etapa 1 se saca con "Probar conexión" la lista real de herramientas y con ella se fija qué se bloquea. Se actualiza `docs/fases/mcp-agentes.md`.
- Regla 11 no cambia: el push sigue siendo solo del runner a `code-mill/…`.

## Fases (una por sesión; no se pasa a la siguiente sin su comprobación)

Estado al 7 dic 2026: fases **0, 1 y 2 comprobadas**; **3** programada y con pruebas, falta desplegarla y verla en Slack; **4 a 7** construidas (agentes, skills, flujo completo y modo autónomo en hnba), con el recorrido de Web medio de punta a punta **pasado**; **8** a medias (documentación hecha; faltan el recorrido desde Slack y los casos de Móvil, Backend y fácil). El detalle, en las Notas de cierre.

Se documentan como trabajo añadido en `docs/fases/flujo-desarrollo-jira.md` (una sección por fase, con sus Notas de cierre) y cubren la parte "Desarrollo" de la fase 24. El flujo crece de a poco: desde la fase 1 siempre hay un flujo que se puede lanzar, y cada fase le agrega un tramo.

| Fase | Qué se construye | Dónde | Cómo se comprueba |
|---|---|---|---|
| **0. Viabilidad** | Nada de producto: cuatro pruebas con el runner real | panel | (a) una Revisión con revisor Codex deja `salida.json` válida; (b) `jira-gestor` bajo un agente del panel crea una subtarea y la transiciona en un caso de prueba, y "Probar conexión" da la lista real de herramientas; (c) JDK 25 + Maven se instalan en el sandbox y `mvn verify` corre (hosts, tiempo, memoria); (d) un flujo mínimo Condición → dos autores excluyentes → paso común termina bien. Lo que falle cambia el plan antes de construir |
| **1. Diagnóstico (solo lectura)** | Skill `validar-desarrollo`, agente `dev-validador`, flujo con `caso` → `caso-claro` → `insumos` → `insumos-ok` → Entrega de texto con el diagnóstico | datos de code-mill | Tres casos desde Slack: uno sin refinar (para con las dudas), uno con insumos faltantes (para, dice qué falta y qué sirve para Claude en Chrome), uno completo (entrega dificultad por sistema). Jira y el repo quedan sin ningún cambio |
| **2. Traza en Jira** | Skill `traza-jira`, agente `dev-jira`; se agregan `subtareas` y `cierre` (todavía sin desarrollo) | datos | En un caso de prueba: caso "en curso", una subtarea por sistema en el orden Backend → Web → Móvil, subtarea de infra si aplica, comentario final. Relanzar no duplica subtareas |
| **3. Informe cada 5 min** | El único cambio de código (migración, `buildFlowProgressText`, `reportFlowProgress`, ajuste) | código de code-mill | `pnpm lint`, `typecheck`, `test`; con `RUNNER_DRIVER=fake` y el ajuste en 60 s se ven los informes en el hilo, ninguno durante una pregunta, ninguno duplicado tras reiniciar `app` |
| **4. Camino fácil, Web** | Agentes `dev-directo` y `revisor-codex`; bloque Web con `cond`, `iniciar`, `directo`, `rev-directo`, `cerrar`; Entrega de branch | datos | Caso fácil de Web: commits en `code-mill/<id>` nacido de `feature/mvp-v1`, verificaciones corridas, una observación de Codex vuelve al autor y se corrige, subtarea "en curso" → "hecho", branch en el hilo |
| **5. Orquestador Web autónomo** | Modo autónomo en `/web-orquestador` (hnba, branch aparte que integra el usuario), `padre-orquestador-web` actualizado, rama media/difícil del bloque Web | hnba + datos | Caso medio de Web: recorre las fases sin detenerse, sin worktree, con commits por fase y `DECISIONES.md`; una vuelta de Revisión corrige sin rehacer las fases; lanzada a mano la skill sigue preguntando |
| **6. Móvil** | Modo autónomo en `/movil-orquestador`, `padre-orquestador-movil`, bloque Móvil; runner con 8 GB | hnba + datos | Caso de Móvil fácil y medio; Figma llega como archivos; las acciones manuales quedan en "Pendiente de una persona" sin bloquear |
| **7. Backend** | Skill `preparar-java`, `mvn25` portable, modo autónomo en `/api-orquestador`, `padre-orquestador-api`, bloque Backend | hnba + datos | Caso de Backend: `mvn verify` corre en el sandbox; el contrato no cambia de forma incompatible sin quedar como pendiente |
| **8. Recorrido completo** | Seeds, documentación (`arquitectura.md`, `CLAUDE.md`, `mcp-agentes.md`), flujo exportado | docs | Un caso que toca Backend + Web + Móvil de punta a punta desde Slack, anotando duración y costo; cancelar a mitad de un orquestador; reiniciar `app` durante el flujo; `sbx ls` sin sandboxes `cm-`; en el remoto solo branches `code-mill/` nuevos |

Las fases 5, 6 y 7 son independientes entre sí: se puede cambiar su orden o dejar una para después sin tocar las demás.

## Fuera de alcance

Grabación del branch y video (queda para la fase 24), pull requests, orden dinámico de sistemas, desarrollo de `infra/` y workflows, reanudar un flujo detenido por insumos (se relanza).

## Notas de cierre

### Cómo quedó el diseño (desvíos del plan de arriba)

- **Un agente por comportamiento, no `dev-validador` y `dev-jira`.** Un paso Agente no tiene texto propio: solo su rol, sus `inputs` y su esquema de salida. Con un agente para dos pasos, el rol tendría que adivinar en cuál está. Quedaron `dev-caso`, `dev-insumos`, `dev-jira-subtareas`, `dev-jira-iniciar`, `dev-jira-cerrar` y `dev-jira-cierre`. Los tres bloques comparten agentes porque cada paso recibe solo los campos de su sistema (`sub_web`, `plan_web`) con `inputs.outputs[].fields`.
- **Los archivos salen todos de `insumos`**, que copia el `SPEC-<CLAVE>.md` que dejó `caso` junto a `CASO.md`, `FIGMA.md` y las imágenes. Quienes programan y revisan los reciben en `/home/agent/insumos/insumos/`.
- **Los padres no llevan Figma ni Jira.** El diseño les llega como archivos; así el token de Figma tampoco está en el sandbox que programa.
- **Un fallo de Jira no detiene el desarrollo:** los pasos de traza devuelven `no-se-pudo` en su salida y el flujo sigue; el cierre lo lista como pendiente.
- **`maxDurationSeconds` del flujo: 24 h; `maxCostUsd`: 60.**
- El flujo está asignado a `agente-fabric` desde el 7 dic 2026 (pedido del usuario): `@agente-fabric DA-62` lo lanza. `dev-cara`, el agente de cara de las pruebas por la API, se borró de la base el 9 dic 2026 con sus cuatro corridas (entre ellas `3ba0c7b5`, la de DA-62): de esas corridas queda lo escrito aquí y en `docs/guias/mejora-de-flujos.md`.
- Agentes con MCP o API (no van en `seeds/`; roles en `flujo-desarrollo-jira/agentes/`):

| Agente | Motor | Límites | MCP / API | Skills | Bloqueado |
|---|---|---|---|---|---|
| `dev-caso` | Claude sonnet | 15 min | `atlassian` (tipo Atlassian, secreto `jira-mcp-token`), todas las de escritura bloqueadas; parámetro `sitio_jira` | `validar-desarrollo` | `Edit`, `NotebookEdit`, `WebFetch`, `WebSearch` |
| `dev-insumos` | Claude opus | 30 min | API `figma` (`api.figma.com`, `X-Figma-Token`, `FIGMA_TOKEN`) | `validar-desarrollo`, `leer-figma` | igual |
| `dev-jira-subtareas`, `-iniciar`, `-cerrar`, `-cierre` | Claude sonnet | 15 min | `atlassian` con `createJiraIssue`, `transitionJiraIssue` y `addOrEditJiraIssueComment` libres; `editJiraIssue`, `executeWrite`, `executeDestructive` y Confluence bloqueadas; `sitio_jira` | `traza-jira` | igual |

### Fase 0. Viabilidad (7 dic 2026) — pasó

Con el runner real, sobre `hnba-digitalapp` y un proyecto de prueba:

- **(a) Revisión con Codex.** Deja `salida.json` válida contra `REVIEW_OUTPUT_SCHEMA`, y la vuelta de observaciones al autor (Claude) funciona.
- **(b) Jira.** `jira-gestor`, lanzado por un agente del panel con el servidor `atlassian`, creó una subtarea en DA-62, la pasó a "En curso" y a "Listo" y la comentó (1 min, US$ 0,61). El hook del proyecto corrió. Las 26 herramientas reales y cuáles escriben, en [mcp-agentes.md](mcp-agentes.md).
- **(c) Java.** Corretto 25 y Maven 3.9.9 se instalan en 12 s; `mvn -B -ntp verify` de `services/`: BUILD SUCCESS en 2 min 23 s, 3.081 pruebas, pico de 1,4 GB (caben los 4 GB por defecto). Hosts: `corretto.aws`, `archive.apache.org`, `repo.maven.apache.org`.
- **(d) Unión de caminos.** Condición → dos autores excluyentes que escriben → paso común: el validador no da `parallel_write` y el flujo termina bien.

### Fase 1. Diagnóstico — pasó (dos de tres caminos)

- DA-62 (refinado): `claro: si`, `insumos: completos`, Web `media`, Backend y Móvil `no-aplica`, Infra `no`; deja `SPEC-DA-62.md`, `CASO.md`, `FIGMA.md` y dos imágenes. Unos 2 min y US$ 1,0. Sin ningún cambio en Jira ni en el repo.
- Una subtarea sin refinar: `claro: no`, y la Entrega de parada con las dudas.
- **No probado:** el camino "faltan insumos". No había un caso que lo provocara.

### Fase 2. Traza en Jira — pasó

- DA-62: caso pasado a "En curso" (`transitionJiraIssue`, transición 21) y subtarea `[Web]` **DA-64** creada (34 s, US$ 0,36). Comprobado en los eventos de la ejecución, no solo en lo que el agente dijo. Solo se crea subtarea de los sistemas que aplican.
- **Relanzar no duplica:** la segunda corrida encontró DA-64 y la reutilizó (18 s).
- `iniciar` pasó DA-64 a "En curso" (17 s, US$ 0,20).

### Fase 3. Informe de avance — programada, falta verla en Slack

Migración `0016_informe_avance`, ajuste `slack_progress_seconds`, `buildFlowProgressText` y `reportFlowProgress`, con pruebas (4 en `slack.test.ts`, más las de `core`). `pnpm lint`, `typecheck` y `test` (1.467) pasan. Desplegado el 7 dic 2026 (`docker compose up -d --build`): la migración se aplicó, el ajuste sale en 300 y el runner siguió latiendo. **Falta** verlo en un hilo real: las pruebas de este trabajo se lanzaron por la API, sin hilo, así que no generaron informes. Para verlo: poner el ajuste en 1 minuto y mencionar a `agente-fabric`, que ya tiene el flujo y listener de Slack, con la clave de un caso.

### Fases 4 a 7. Desarrollo

- Agentes en `seeds/`: `padre-orquestador-web` (actualizado), `-movil`, `-api`, `dev-directo`, `revisor-codex` (Codex). Skill `preparar-java`.
- Proyecto `hnba-digitalapp`: se agregaron a la red los hosts de Node, Yarn, npm, Corretto y Maven.
- Flujo completo: 33 pasos (35 desde la versión 4), validado sin problemas; exportado en [flujo-desarrollo-jira/flujo.json](flujo-desarrollo-jira/flujo.json).
- **hnba-digitalapp:** el modo autónomo de los tres orquestadores, `mvn25` fuera de macOS y la excepción en `CLAUDE.md` y la constitución están en el branch local `chore/orquestadores-modo-autonomo` (commit `1131ace`, nace de `origin/feature/mvp-v1`, **sin push**). Lo integra el usuario. Mientras no esté en el branch base, los padres funcionan igual: su rol repite esas reglas.
- **No probado:** caso fácil (`dev-directo`), Móvil (necesita `RUNNER_SANDBOX_MEMORY=8g`) y Backend dentro del flujo; no hay casos refinados de esos tipos. `preparar-java` como skill se probó suelta en la fase 0, no desde `padre-orquestador-api`.

### Recorrido completo de Web medio (7 dic 2026) — pasó

DA-62 ("Rediseño posición consolidada del aplicativo web"), lanzado por la API, flujo `3ba0c7b5`: **terminó bien en 49 min 47 s y US$ 7,56**, sin intervención.

| Paso | Tiempo | Costo | Resultado |
|---|---|---|---|
| `caso` | 40 s | 0,30 | `claro: si` |
| `insumos` | 1 min 6 s | 0,69 | completos; Web `media`, lo demás no aplica |
| `subtareas` | 18 s | 0,21 | reutilizó DA-64 |
| `iniciar-web` | 17 s | 0,20 | DA-64 en curso |
| `orq-web` (vuelta 1) | 33 min 32 s | 5,20 | `/web-orquestador` recorrió sus fases sin detenerse: spec, diseño con su revisor, plan, desarrollo, revisiones de seguridad y diseño, documentación. Sin worktree, un commit por fase. `typecheck`, `lint`, 1.550 pruebas y `build` en verde |
| `rev-orq-web` (vuelta 1) | 2 min 53 s | — | Codex: 2 observaciones concretas (foco y desplazamiento con teclado), con archivo y línea |
| `orq-web` (vuelta 2) | 5 min 12 s | 0,44 | corrigió solo las dos observaciones, con pruebas nuevas y un commit; **no volvió a recorrer la skill** |
| `rev-orq-web` (vuelta 2) | 2 min 38 s | — | aprobado |
| `cerrar-web` | 28 s | 0,31 | DA-64 hecha, con su resumen |
| `cierre` | 23 s | 0,22 | comentario final en DA-62 con el branch |
| `entrega` | — | — | branch `code-mill/3ba0c7b5`, 7 commits sobre `feature/mvp-v1`, en el remoto |

- El costo de las ejecuciones de Codex no se registra (sale vacío).
- El orquestador dijo `terminado: no` en la primera vuelta porque no pudo ver el resultado en un navegador y se apartó del Figma donde el sistema de diseño manda; lo dejó como pendiente de una persona y el flujo siguió. Eso es lo esperado: `terminado` informa, no decide el camino.
- La skill de hnba que corrió **no tenía** el apartado "Modo autónomo" (el branch base no lo trae todavía): bastó el rol del padre.
- Al terminar no quedó ningún sandbox `cm-`.
- Comprobado en el remoto: los 7 commits tocan solo `apps/web`, `specs/web` y `docs/design/web`; ni `package.json`, ni el archivo de bloqueo, ni contratos, ni `.claude/`. `DECISIONES.md` quedó como artefacto en las dos vueltas. En Jira: DA-64 a "En curso" (transición 21), comentario y "Listo" (31); comentario final en DA-62, cuyo estado el cierre no toca.
- El apartado "Modo autónomo" de las skills de hnba **no se ejercitó** (ni que sin la marca sigan preguntando): se probará cuando el branch esté integrado. Ese branch cambia además `.specify/memory/constitution.md`, que pide aprobación explícita y no lleva subida de versión: lo decide el usuario al integrarlo.
- **No probado en este recorrido:** lanzarlo desde Slack (informes de avance, entrega en el hilo), cancelar a mitad de un orquestador, reiniciar `app` durante el flujo, y la pregunta "seguir / cancelar" tras dos vueltas con observaciones.


### Revisión tras DA-62: el resultado no se parecía al Figma (8 dic 2026)

El recorrido de arriba "pasó" y entregó "✅ desarrollo terminado", pero la pantalla no se parecía al diseño. Se revisó la corrida (salidas, artefactos, eventos y lo que quedó en el branch) y se cambió el flujo. **No se volvió a correr:** lo de abajo está guardado y validado, no probado.

La revisión siguiente empieza por las predicciones de esta entrada en la bitácora: [../guias/mejora-de-flujos.md](../guias/mejora-de-flujos.md).

**Dónde falló, por orden de peso**

1. **El design system le ganó al Figma.** Quien programó vio las imágenes y descartó cabecera y menú oscuros, íconos, fondo de marca, panel de movimientos y tarjeta seleccionada ancha, citando el `DESIGN_SYSTEM.md` de hnba (§11, §7, §5.3, §5.4). `plan_web` decía "Seguir FIGMA.md y DESIGN_SYSTEM" sin orden; el rol del padre mandaba decidir por compatibilidad y convenciones y no tocar lo pendiente de definir; y los agentes web de hnba miden contra el design system, no contra el Figma.
2. **Nadie comprobó el parecido.** El autor dijo `terminado: "no"` por el criterio "se ve como el diseño" y ningún paso leía ese campo. `revisor-codex` leyó `FIGMA.md` pero no abrió las imágenes, y su rol excluía de las observaciones lo que el autor anotara como pendiente.
3. **La Entrega decía "terminado" siempre.**
4. **El diseño llegaba pobre.** `leer-figma` está hecha para refinar: un `FIGMA.md` de 2.290 bytes en prosa y dos imágenes a 960×540 de la misma pantalla. Sin colores, tipografía, medidas ni recursos. Agravó; no fue lo que decidió.
5. Sin navegador en el sandbox, y el Inicio de hnba pide un login real de Auth0 en `yarn dev`.

No eran fallos del flujo: la contraparte y la hora de cada movimiento (el contrato no las trae) y los dos bloques fuera de alcance. La captura con la que se comparó estaba en modo oscuro; el Figma solo define el claro.

**Decisiones del usuario:** cuando el Figma y el design system chocan, manda siempre el Figma, y el flujo cambia tokens y documento en un commit aparte. Íconos, logo y fondos se exportan del Figma como archivos y entran al repo como recursos propios, sin dependencia nueva. Esto va contra la regla de hnba de aprobar a mano cada cambio de su design system: el rol del padre dice que el encargo es esa aprobación.

**Qué cambió** (datos por la API, con su copia en el repo; ningún cambio de código)

| Qué | Versión | Cambio |
|---|---|---|
| Skill `figma-desarrollo` | 2 (nueva, en `seeds/`) | Paquete para quien programa: `FIGMA.md` por sección con medidas, colores, radios, sombras y tipografía sacados de los nodos (`scripts/nodos.jq`), pantalla a escala 1 y hasta 6 recortes a escala 2, hasta 8 recursos SVG o PNG, tabla de choques con el design system y lista de lo que queda fuera |
| Skill `validar-desarrollo` | 2 | Usa `figma-desarrollo`; un choque con el design system no es faltante; el plan de un sistema con diseño dice "manda el Figma" y sube a 2.500 caracteres |
| Skill `traza-jira` | 2 | La parte D deja `estado` y lista cada desvío del diseño |
| `dev-insumos` | 2 | Skills `validar-desarrollo` y `figma-desarrollo` (la API `figma` queda ligada a esta); 45 min y 150 turnos |
| `padre-orquestador-web` | 5 | Sección "El diseño manda"; modelo `opus` |
| `padre-orquestador-movil`, `dev-directo` | 4 | La misma regla |
| Los cuatro que programan (también `padre-orquestador-api`, v3) | | `terminado` es `no` solo por algo suyo sin hacer: lo que el sandbox no puede correr (navegador, e2e) va en `pendientes`. Sin esto, todo caso web llegaría como "con pendientes" |
| `revisor-codex` | 3 | Abre las imágenes y compara sección por sección; un criterio sin cumplir es observación aunque el autor lo anote como pendiente; su mensaje final nombra las imágenes que abrió (Codex no deja evento al mirarlas) |
| `dev-jira-cierre` | 2 | Regla de `estado` |
| Flujo `desarrollo-jira` | 4 (35 pasos) | Los seis autores dejan `diseno` y `desvios`; las Revisiones reciben la salida de su autor y pasan a `maxRounds: 3`; `cierre` recibe `terminado`, `diseno`, `desvios` y los veredictos y deja `estado`; Condición `estado-final` → `entrega` o la nueva `entrega-parcial` ("⚠️ entregado con pendientes") |

`leer-figma` no se tocó: la usa `agente-refinador` y los agentes toman siempre la última versión de una skill.

**Comprobado sin correr el flujo:** `validar-flujo.ts` sin problemas, `problems` vacío tras guardar, y la vista previa de `insumos`, `orq-web`, `rev-orq-web` y `cierre` con las reglas, los campos y las skills nuevas. `nodos.jq` se probó con una respuesta de Figma armada a mano, no con una real.

**Sin probar hasta la próxima corrida**

- Que `figma-desarrollo` quepa en los límites de la API de Figma y en los 20 artefactos de un paso, y que `nodos.jq` lea bien un archivo real (y que el `jq` del sandbox lo acepte).
- Que quien programa siga el Figma frente al design system de hnba, y que sus subagentes de diseño no lo devuelvan al design system.
- Que Codex abra las imágenes.
- La rama `entrega-parcial`, y la pregunta "seguir / cancelar" al agotar las tres vueltas. Un revisor más exigente la hace más probable, y **sin hilo de Slack esa pregunta hace fallar el flujo**: hay que lanzarlo desde Slack.
- El costo: `padre-orquestador-web` con `opus`, una tercera vuelta y un paso `insumos` más largo suben lo que costó el recorrido anterior (US$ 7,56). Estimación sin medir: entre US$ 20 y 35 para un caso como DA-62. El tope del flujo sigue en US$ 60: al llegar, el motor no arranca más pasos y el flujo falla, con lo ya subido en el branch.
- Las versiones 3 de `padre-orquestador-web` y `-movil`, la 2 de `-api` y la 3 de `dev-directo` quedaron con una frase dañada (un error al guardarlas); las vigentes la corrigen. No restaurar esas.

Al relanzar DA-62 nace un branch nuevo desde `feature/mvp-v1`; no continúa `code-mill/3ba0c7b5`. El resultado se compara en modo claro.

**Queda fuera**

- **Verlo en un navegador.** Hace falta Chromium en el sandbox (sin probar: hosts de descarga y paquetes del sistema) y una entrada al Inicio de hnba sin Auth0 (su `TODO(decision)` TD-5). Hasta entonces el parecido se revisa contra el código y las dos entregas lo dicen.
- **hnba-digitalapp.** Su `DESIGN_SYSTEM.md` (línea 3), `/web-orquestador` y los agentes `web-*` siguen diciendo que manda el design system, y `/web-orquestador` no tiene el paso "Referencia de Figma" que sí tiene el de móvil. Hoy lo corrige el rol del padre; conviene alinearlo en el proyecto.
- Contraparte y hora de los movimientos: piden cambio de contrato, otro caso.

### SonarQube en el flujo (12 dic 2026) — preparado en el repo, sin guardar en el panel

Pedido del usuario: que lo que el flujo programa pase por el SonarQube de hnba (POC; su guía está en `infra/sonarqube-poc/README.md` y `ANALISIS-LOCAL.md` de ese repo). **Nada de esto está vivo todavía**: falta la prueba de viabilidad, que depende de tres cosas del usuario (abajo).

**Decisiones del usuario (11 dic 2026)**

- Analizan quien programa (y corrige antes de terminar) y `revisor-codex` (lo que falle es una observación).
- Proyectos de SonarQube propios de code-mill, uno por sistema; no los `agente-claude*`, que se usan a mano.
- Todo se configura desde el panel, por agente y sin código nuevo. Ni la URL, ni una key, ni el token se escriben en skills, roles, seeds o documentos de code-mill.

**Cómo queda**

| Pieza | Cambio | Dónde |
|---|---|---|
| Skill `analizar-sonar` (nueva) | Scripts `analizar-maven.sh` (JaCoCo por línea de comandos, plugin de Maven), `analizar-js.sh` (scanner de npm `@sonar/scan`, sin Docker) y `resultado.sh` (comprueba que el último análisis sea del commit actual y separa lo del cambio de lo ajeno: issues de código nuevo, cobertura y duplicación por archivo). Reglas de la guía de hnba: nunca `sonar.branch.name`, `-X` ni `-Dsonar.token`; fuentes nunca la raíz de la app; no callar issues; corregir solo lo propio | `seeds/skills/analizar-sonar/` |
| `padre-orquestador-api`, `-web`, `-movil`, `dev-directo` | Sección "SonarQube": analizar al final y con todo en commit, corregir lo propio (hasta tres vueltas) y dejar `sonar` y `sonar_detalle` | `seeds/agents/*/ROLE.md` |
| `revisor-codex` | Analiza el sistema del plan; issue en archivo del autor o gate que falla por su cambio = observación; lo ajeno y "no se pudo" van en su respuesta final (`SonarQube: …`), no al autor | `seeds/agents/revisor-codex/ROLE.md` |
| `traza-jira` (parte D), `dev-jira-cierre` | `estado` es `completo` solo si `sonar` es `aprobado` o `no-aplica`; lo demás va a `pendientes` | `seeds/skills/traza-jira/`, `flujo-desarrollo-jira/agentes/dev-jira-cierre.md` |
| Flujo, versión 5 | Los seis autores dejan `sonar` (`aprobado`, `con-hallazgos`, `no-se-pudo`, `no-aplica`) y `sonar_detalle`; las seis Revisiones y `cierre` los reciben. Validado con `validar-flujo.ts`: 35 pasos, sin problemas | [flujo-desarrollo-jira/flujo-v5-borrador.json](flujo-desarrollo-jira/flujo-v5-borrador.json) (al guardarlo, se exporta a `flujo.json` y el borrador se borra) |

Configuración que llevan los cinco agentes que analizan (en el panel; no va en `seeds/` porque cita un secreto por id):

- Skill `analizar-sonar`.
- API externa `sonar`: host de SonarQube, encabezado `Authorization`, secreto `sonar-token`, variable `SONAR_TOKEN`, skill `analizar-sonar`. El token no entra al sandbox (regla 5): el scanner envía el marcador como `Bearer` y el proxy lo sustituye.
- Parámetros `sonar_url`, `sonar_proyecto_backend`, `sonar_proyecto_web`, `sonar_proyecto_movil`.

Un agente sin `sonar_url` deja `sonar: no-aplica` y el flujo sigue como antes: así el mismo flujo sirve a un proyecto sin SonarQube.

**Un gate en rojo solo por código ajeno no hace parcial la entrega.** "Código nuevo" son los últimos 30 días de todo el proyecto, así que el gate puede fallar por cambios de otros. `sonar` mide el cambio, no el proyecto: es `aprobado` si no queda nada por corregir en los archivos del cambio, y lo ajeno va en `sonar_detalle` y en el comentario de Jira. Es la regla de hnba ("corrige solo lo tuyo; lo demás se reporta"); si se quiere más estricto, se cambia en la skill y en `dev-jira-cierre`.

**Falta del usuario, antes de la viabilidad**

1. En hnba, `infra/sonarqube-poc/config/terraform.tfvars`: tres proyectos para code-mill en `analyzers` y en `agent_projects`, con `plan` y `apply` de `config/`.
2. En el panel, proyecto hnba: secreto `sonar-token` (el de `agent-analysis`) y el host de SonarQube en la lista de red.
3. Un runner con `sbx` en marcha.

**Viabilidad pendiente (decide si esto sigue así)**. Una ejecución suelta de un agente de prueba con la API y los parámetros, sobre hnba:

1. `sbx` acepta una IP como host de un secreto y de la red (SonarQube no tiene dominio), y su certificado vale en el sandbox.
2. `resultado.sh` responde (el marcador se sustituye en `Authorization: Bearer`).
3. `analizar-maven.sh` autentica con `SONAR_TOKEN` y analiza `services/`. Si el plugin enviara autenticación básica, el marcador iría en base64 y no se sustituiría.
4. `analizar-js.sh` analiza `apps/web` sin Docker; hosts que el proxy rechace; si necesita el JDK de `preparar-java` (hoy web y móvil no la llevan).
5. Tiempo, memoria y que el repo quede limpio. En particular, si `revisor-codex` cabe en sus 40 minutos con cobertura, análisis y comparación con el Figma.
6. Qué refs remotos hay en el clon del sandbox (el `origin/<base>` que pide `resultado.sh`; en hnba el branch por defecto del remoto no es el base del proyecto) y si el servidor devuelve el commit del análisis (`project_analyses/search`, campo `revision`).

Si falla 1, 2 o 3 se replantea con el usuario: no se mete el token en el sandbox. Probado hasta ahora solo sin SonarQube: `resultado.sh` con un `curl` de mentira y un repo temporal (solo ajeno, issue propio, cobertura propia baja, análisis de otro commit, base inexistente); `pnpm test --project db` y `pnpm lint`; y, contra un servidor local que registra encabezados, que `sonar-maven-plugin:5.9.0.7382` y `@sonar/scan` 5.1.0 envían `Authorization: Bearer` con el valor literal de `SONAR_TOKEN` (y que los dos piden un JRE al servidor, `api/v2/analysis/jres`). El flujo vivo (v4) es igual al `flujo.json` del que sale el borrador.

**Límites**

- El servidor no analiza ramas: dos corridas a la vez sobre el mismo sistema se pisan el análisis.
- El token vence con la POC (`expires_on`): desde ahí los pasos dejan `no-se-pudo` y la entrega sale "con pendientes".
- Fuera del análisis: código nativo de móvil, `infra/` y `contracts/`.
- Cobertura o duplicación del código nuevo pueden hacer fallar el gate: más trabajo del autor y más probable agotar las tres vueltas de la Revisión.
- El hook `pre-push`, `AGENTS.md` y el CI de SonarQube de hnba están en su branch `chore/sonarqube-poc`, sin integrar, y el flujo no los usa: el runner hace push con su propio hook.

### SonarQube antes y después (13 dic 2026) — preparado en el repo, sin guardar en el panel

Decisión del usuario: SonarQube Community no analiza ramas, así que se mide el sistema **antes y después** del desarrollo y no debe quedar nada por corregir (opción A: cero issues en los archivos que el cambio toca, nuevos o viejos; cero issues nuevos en otros archivos; sin tocar lo ajeno lejos del cambio). Y que quien mire la corrida encuentre un PDF con el antes y el después. Esto sustituye lo anterior ("solo lo propio, por la ventana de 30 días").

| Pieza | Cambio |
|---|---|
| Flujo, versión 5 (borrador) | 3 pasos nuevos, `sonar-base-backend`, `-web` y `-movil` (38 pasos): un agente de solo lectura por sistema, justo después de `iniciar-<s>`, que analiza el branch base y deja el artefacto `sonar-antes-<s>.json`. Lo reciben, por `inputs.files`, los autores (`orq-` y `directo-`) y las Revisiones. Va en un paso aparte porque cada vuelta de Revisión arranca un sandbox nuevo, un autor no puede medir "antes" después de haber programado, y `inputs.files` solo entrega la última vuelta buena del paso nombrado |
| Agente `dev-sonar-base` (nuevo) | Rol en `agentes/dev-sonar-base.md` (cita el secreto de SonarQube: no va en `seeds/`). Lleva lo mismo que los autores: skill `analizar-sonar`, `preparar-java`, `preparar-node`, API `sonar` y parámetros `sonar_*` |
| Skill `analizar-sonar` | `foto.sh` (instantánea completa en JSON: gate, medidas, todos los issues abiertos paginados, hotspots y líneas nuevas por archivo), `comparar.py` (aplica la regla A) e `informe.py` (PDF con solo la biblioteca estándar de Python: la imagen del sandbox trae `python3` sin librerías ni red). `resultado.sh` es ahora un envoltorio de los dos primeros; recibe la instantánea de antes como quinto argumento |
| Roles de los cuatro que programan | "La meta es cero", la limpieza de lo viejo en un **commit aparte** (`Sonar: …`) y con una prueba que fije el comportamiento antes de cambiarlo, y el PDF `sonar-<sistema>.pdf` como artefacto |
| `revisor-codex` | Usa la base del paso `sonar-base`, no la rehace (tiene 40 min). Un issue viejo en un archivo del autor, uno nuevo en otro archivo, o una limpieza mezclada con el cambio funcional, es observación |

**El PDF** sale de los JSON de los scripts y no lleva la URL de SonarQube ni la key. Queda como artefacto del paso del autor, uno por sistema, y el panel lo ofrece como descarga (`StepFiles`: imágenes y video se ven aquí, el resto se descarga; no se abre un artefacto como página).

**Riesgos que hay que decir**
- Con "cero en todo archivo que se toca", un cambio chico en un archivo viejo puede arrastrar mucha limpieza, y se pueden agotar las tres vueltas (`con-hallazgos`). En autenticación, sesión o pagos, la limpieza no debe cambiar comportamiento (por eso lleva prueba primero y commit aparte).
- Los hotspots de seguridad no son issues: no se "corrigen". Se listan y van a `pendientes`.
- Un autor ahora recibe un archivo más: `maxInputFiles` es 20 y `insumos` ya manda los recursos del Figma.
- Dos corridas a la vez sobre el mismo sistema se pisan el análisis (el servidor guarda uno por key): hay que serializarlas.
- El doble análisis (base y cambio) duplica el tiempo de Maven.
- `foto.sh` quita el prefijo `<key>:` de cada componente y asume que lo que queda es la ruta relativa a la carpeta analizada; en un multi-módulo Maven puede traer el módulo delante. Se comprueba con el servidor real.

**Probado sin servidor** (un `curl` de mentira que responde como SonarQube, repo temporal): paginación con 1.100 issues, corregidos / viejos / nuevos propios / nuevos en archivo ajeno, hotspot, cobertura que falla el gate, sin instantánea de antes, y el PDF de varias páginas con tildes, revisado a la vista y con `pypdf`. `pnpm lint`, `pnpm test --project db` y `validar-flujo.ts` (38 pasos) sin problemas. **Sin probar:** todo lo que depende del servidor real y del sandbox (la viabilidad de arriba, más: el generador del PDF corriendo en el sandbox, el tiempo del doble análisis y la forma real de los componentes).

### Subtareas del refinador que no bloquean y limpieza de Jira (13 dic 2026) — vivo en el panel

- **Solo frena el desarrollo una subtarea `[Validar]` o `[Configurar]` abierta que diga `Bloquea: desarrollo`.** El refinador escribe esa línea (o `Bloquea: verificación`, la opción por defecto si duda) al crearla; `dev-caso` la lee y `insumos` solo se detiene por las que bloquean. Las demás se anotan al comienzo de `notas` ("Subtareas abiertas que no bloquean…") y `dev-jira-cierre` deja `estado: con-pendientes` y las lista. Una subtarea sin la línea no bloquea. Guardado en el panel el 13 dic: skills `validar-desarrollo` v5, `refinar-spec` v9, `refinar-preguntas` v11 y el rol de `dev-jira-cierre` v3 (el rol vivo más esta regla: el archivo del repo es la versión con SonarQube, aún sin activar).
- **Limpieza de Jira al publicar.** El refinador anuncia en el resumen una sección "Limpieza de Jira" y, solo con "publicar", cierra con un comentario las subtareas que él creó y ya no aplican. **No puede borrar adjuntos**: el conector de Atlassian no ofrece esa operación. Lo avisa al final, claro, para que la persona borre a mano los SPEC anteriores. `validar-desarrollo` toma el `SPEC-<CLAVE>*.md` más reciente por fecha y lo guarda siempre como `SPEC-<CLAVE>.md`, porque Jira renombra con un identificador el adjunto nuevo cuando ya hay uno con ese nombre.
- Probado con DA-69 (13 dic): publicar cerró DA-72 con comentario; el flujo se detuvo en `insumos` por DA-71, DA-78 y DA-79 (esto fue **antes** del cambio de "no bloquea"); `caso` tomó el SPEC con sufijo. Sin probar: que el flujo siga de `insumos` hacia los pasos de programación con subtareas abiertas que no bloquean.

### Etapa en el título de las subtareas (16 dic 2026) — vivo en el panel, sin probar

Tras DA-55: desde el caso no se distinguían las subtareas previas, las de la fábrica y las posteriores. Ahora el título empieza por la etapa: `[1·Antes de desarrollar]` y `[3·Después de desarrollar]` (pendientes del refinador, y `[Infra/CI]` en la 3) y `[2·Desarrollo]` (`[Backend]`, `[Web]`, `[Móvil]`). El formato, la tabla y lo que hay que respetar están en `agente-refinador.md`, "Etapa en el título de las subtareas". Lo que frena el desarrollo sigue siendo la línea `Bloquea:` de la descripción, no el título.

Guardado en el panel (hnba-digitalapp): `refinar-preguntas` v14, `refinar-spec` v12, `validar-desarrollo` v7 y `traza-jira` v3. La v3 de `traza-jira` se guardó desde el texto vivo más este cambio, **sin** lo de SonarQube, que sigue solo en el repo: por eso el archivo de `seeds/` no es igual a lo vivo, y `guardar-version.py` lo dirá la próxima vez.

Las subtareas que ya existen (DA-70 a DA-72, DA-78 a DA-80, DA-84 a DA-87…) conservan su título: ningún agente renombra una subtarea. Sin probar con un caso real.

### Queda por limpiar a mano

- Jira: la subtarea **DA-63** (prueba de la fase 0, en DA-62).
- Remoto de hnba: el branch **`code-mill/73c45b2b`** (prueba de la fase 0).
- Panel: los agentes `f0-*` y el flujo `f0-union-codex` quedaron desactivados.

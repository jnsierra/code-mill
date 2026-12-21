# Fase 13. Agentes y skills del proyecto

## Objetivo

Comprobar y dejar documentado cómo un agente padre de code-mill invoca en modo headless a los agentes y skills que trae el proyecto, y qué necesita el sandbox para que funcionen.

## Requisitos previos

Fase 12 (para que el trabajo quede en un branch). Acceso de solo lectura al proyecto de referencia, registrado como proyecto en el panel. Leer "Agentes y skills del proyecto" y la regla 12.

## Tareas

- [x] Registrar el proyecto de referencia con su branch base, sus branches prohibidos y la lista de red que necesite para instalar dependencias. Medir cuánto tarda la instalación dentro del sandbox y si cabe en la memoria fijada. _Medido sobre una copia local del repo; el alta en el panel real queda como paso manual (ver notas)._
- [x] Probar, con ejecuciones sueltas desde el panel, que un agente padre puede: (a) delegar en un agente de `.claude/agents` por su nombre; (b) usar una skill invocable por el modelo; (c) invocar con la barra una skill que tiene `disable-model-invocation: true`. Anotar qué funciona con cada motor. _Hecho con el código del runner, sin pasar por el panel (ver desvíos)._
- [x] Comprobar qué pasa con un agente o skill del proyecto que intenta preguntar a la persona, y cómo redactar el prompt padre para que decida solo y lo deje anotado.
- [x] Comprobar que los hooks del proyecto se ejecutan dentro del sandbox y con qué herramientas cuentan; instalar lo que falte o documentar el límite.
- [x] Comprobar qué ve el agente del proyecto cuando le falta un MCP (Jira, Figma) y redactar la instrucción del padre para trabajar sin ellos.
- [x] Escribir uno o dos agentes padre de ejemplo (prompt de rol y skills) y guardarlos en `seeds/`.
- [x] Guía `docs/guias/proyectos-con-agentes.md`: cómo escribir un agente padre, qué tipos de skill se pueden invocar, y el aviso de que registrar un proyecto es confiar en su contenido. Poner ese aviso también en la pantalla Proyectos.
- [x] Si algo de lo probado contradice el diseño, actualizar `docs/arquitectura.md` y las fases afectadas.

## Fuera de alcance

Flujos. MCP y secretos dentro del sandbox. Modificar el proyecto de referencia. Compilar iOS o Android dentro del sandbox.

## Criterio de terminado

Una ejecución "escribe" con un agente padre hace que un agente del proyecto implemente un cambio pequeño, y el resultado queda en su branch `code-mill/<id>`. La guía dice qué se puede invocar y qué no, con lo observado.

## Cómo verificar

Ejecuciones reales con `sbx` contra el proyecto de referencia (gastan tokens). Revisar en el log del panel las llamadas al agente o skill del proyecto. No hay pruebas automáticas nuevas salvo las de los seeds.

## Notas de cierre

**Estado: terminada, falta la prueba manual** desde el panel contra el repo real (pasos al final). `pnpm lint`, `pnpm typecheck` y `pnpm test` pasan (669 pruebas), y también `pnpm test:sbx` (5 pruebas con `sbx` y los dos motores, corrida antes de empezar y otra vez después de tocar los adaptadores). Al final, `sbx ls` sin sandboxes.

**Hay un hallazgo de seguridad que conviene leer primero: el punto 1 de "Lo que contradijo el diseño".**

### Cómo se probó

Las ejecuciones reales corrieron con `runJob`, `RepoMirror` y `SbxDriver` (el código del runner), con un plano de control en memoria y con una copia local, bare, del proyecto de referencia como remoto. Es el mismo montaje de `apps/runner/src/sbx.integration.test.ts`. El proyecto de referencia no se tocó: ni su carpeta, ni su remoto en GitHub.

Fueron 10 ejecuciones con motor (9 con Claude `sonnet`, unos 4 USD en total; 1 con Codex) y una docena de sandboxes de sondeo, sin agente, para medir instalación, memoria y herramientas. Versiones: `sbx` v0.55.0, Claude Code 2.1.335, Codex 0.173.0.

### Qué se observó

| Prueba | Resultado |
|---|---|
| (a) Delegar en un agente de `.claude/agents` | **Claude: sí.** `tool_use` de `Agent` con `subagent_type: "web-security-reviewer"`; sus herramientas y su informe quedan en el log. **Codex: no lo conoce**; leyó el archivo y lo siguió con un subagente genérico propio |
| (b) Skill invocable por el modelo | **Claude: sí**, `Skill` con `speckit-analyze`. **Codex:** no está registrada; leyó `SKILL.md` y lo siguió |
| (c) Skill con `disable-model-invocation: true` | Con `Skill`, error: «cannot be used with Skill tool due to disable-model-invocation… Do not replicate this skill's workflow by other means». **Con `/web-orquestador` al comienzo del prompt de rol, sí:** corrió sus fases, seis skills de spec-kit y cuatro agentes del proyecto. Codex no tiene ese candado |
| Preguntar a la persona | `AskUserQuestion` no existe en modo headless. El modelo termina con la pregunta en su respuesta. Con el prompt del padre, decide y deja `DECISIONES.md` como artefacto (19 decisiones en la ejecución del orquestador, con una sección de pendientes) |
| Hooks del proyecto | Corren, también en los subagentes (`agent_type` llega al hook). Hay `bash`, `jq`, `python3`, `git`, `curl`. Un hook que llama a `node` falla sin bloquear y sin avisar. El único hook del proyecto de referencia apunta a herramientas MCP de Jira: funciona a mano dentro del sandbox, pero nunca se dispara |
| Falta un MCP | El agente arranca sin esas herramientas y lo dice («no tengo ninguna herramienta de Jira»); no falla ni inventa |
| Instalación | Node: 5 s con la skill `preparar-node`. Web: 17 s. Móvil: 22 a 30 s. Hosts: `nodejs.org`, `repo.yarnpkg.com`, `registry.yarnpkg.com` |
| Memoria (4 GB) | Todo lo de la web cabe. Las pruebas de la app móvil no: mueren a los 6 min. Con 8 GB pasan en 10 min 38 s (4,2 GB) |

**Criterio de terminado.** Una ejecución que escribe, con `padre-desarrollo`, hizo que el agente `web-desarrollador` del proyecto implementara una función con su prueba; el padre corrió `typecheck`, `lint`, `test` (1554 pruebas) y `build`, y el commit quedó en su branch `code-mill/…` del remoto local, con el evento `push`. 5 min 50 s y 0,43 USD. La misma tarea con `padre-orquestador-web` dejó seis commits en otro branch: 9 min 11 s y 1,50 USD. El branch base no cambió en ninguna.

### Qué quedó hecho y dónde

- **`seeds/skills/preparar-node`**: `SKILL.md` y `scripts/instalar-node.sh`. Instala Node en `~/.local/node` y enlaza `node`, `npm`, `yarn` y `pnpm` en `~/.local/bin`.
- **`seeds/agents/padre-desarrollo`** y **`seeds/agents/padre-orquestador-web`**, los dos con Claude `sonnet` y la skill `preparar-node`.
- **`docs/guias/proyectos-con-agentes.md`**: la guía.
- **Panel**: aviso de confianza en la lista de Proyectos y en "Nuevo proyecto" (`TrustNotice` en `ProjectsPage.tsx`, clase `.notice.block`).
- **Adaptadores** (`packages/engines`): los dos motores arrancan sin servidores MCP, y el primer evento de Claude lleva `mcpServers`.
- **Pruebas nuevas**: los seeds cumplen las reglas del panel y cargan con su script adjunto (`packages/db/src/seed.test.ts`); la barra solo la puede poner el prompt de rol (`packages/core/src/prompt.test.ts`); los comandos de los motores y `mcpServers` (`packages/engines/src/engines.test.ts`); el aviso del panel (`apps/web/src/App.test.tsx`); y `pnpm test:sbx` exige que Claude arranque con cero servidores MCP.
- `docs/arquitectura.md`, `CLAUDE.md`, `AGENTS.md` y las fases 15, 21 y 24 quedaron actualizados.

### Lo que contradijo el diseño

1. **El sandbox no estaba aislado de la cuenta de Claude del host.** El diseño daba por hecho que en el sandbox no hay MCP. Sí había: el login de Claude trae los conectores de esa cuenta de claude.ai. En este equipo eran 94 herramientas `mcp__…` (correo, documentos, calendario y diseño), varias conectadas, al alcance de un motor que corre con permisos omitidos y que recibe texto de Slack. Pasan por `api.anthropic.com`: la lista de red no las frena. Además `sbx` configura una pasarela MCP del host (`mcp-gateway`) en los dos motores. **Se cerró en esta fase**: `--strict-mcp-config` en Claude y `-c mcp_servers.mcp-gateway.enabled=false` en Codex. No estaba en las tareas; se hizo porque el diseño dice que MCP queda fuera de la 0.1 y que ningún secreto entra al sandbox, y lo que había era lo contrario. Afecta a todas las ejecuciones, también a las ya existentes de `agente-question`. Si la persona dueña prefiere otra salida (por ejemplo dejar solo Figma), es quitar o cambiar una línea en `packages/engines/src/claude.ts`.
2. **Queda una parte sin cerrar, y es decisión de la persona dueña.** Claude Code conserva en el sandbox herramientas propias que actúan con la cuenta del host: `WebSearch` (sale por el proveedor, no por la lista de red), `RemoteTrigger`, `CronCreate` y `Workflow` (tareas en la nube), `PushNotification`, `DesignSync`. No se comprobó cuáles funcionan en modo headless. Dos salidas: una cuenta de Claude dedicada a la fábrica, o `--disallowedTools` en el adaptador. Quedó en "Riesgos conocidos".
3. **La barra no puede ir "al inicio del prompt" a secas.** El prompt lo arma `buildRunPrompt` y empieza por el prompt de rol. La barra va al comienzo del **prompt de rol**: un agente padre por skill orquestadora. Tiene una ventaja: el pedido nunca queda al comienzo, así que quien escribe en Slack no puede lanzar una skill.
4. **Leer el `SKILL.md` de una skill bloqueada y seguirlo no es una opción con Claude**: el propio error lo prohíbe. `padre-desarrollo` lo dice.
5. **Ninguna imagen trae Node** (el diseño solo lo decía de Codex). No hay un paso de preparación del sandbox: lo instala el agente con una skill, en cada ejecución.
6. **4 GB no alcanzan para las pruebas de la app móvil** del proyecto de referencia. La memoria es del runner, no del proyecto ni del agente.
7. **Codex no sirve como motor de un padre** que dependa de los agentes del proyecto.

### Decisiones

1. **Dos padres, no uno.** `padre-desarrollo` es genérico y delega por nombre. `padre-orquestador-web` muestra la forma de la barra; su primera línea nombra una skill del proyecto de referencia, y su descripción dice que hay que cambiarla.
2. **Node se instala con una skill**, no con un paso del runner ni con un comando por proyecto. Un comando de preparación por proyecto sería más rápido y no gastaría turnos, pero es un campo nuevo del proyecto que el runner ejecutaría: una decisión de diseño que no se tomó aquí.
3. **El script enlaza en `~/.local/bin`**, que ya está en el `PATH`. Escribir el `PATH` en `/etc/sandbox-persistent.sh` no bastó: la sesión del motor que ya estaba abierta no lo vio y el agente tuvo que cargarlo a mano.
4. **La suma de Node se comprueba contra `SHASUMS256.txt` del mismo sitio**: detecta una descarga rota, no un sitio falso.
5. **El aviso del panel no menciona las pruebas de Maestro en el host**, porque eso todavía no existe. La fase 20 debe ampliarlo.
6. **`mcpServers` en el primer evento.** Que el motor arranque sin MCP depende de una opción de un CLI que cambia de versión; así queda a la vista en cada ejecución y lo vigila `pnpm test:sbx`.

### Desvíos del plan

- **Las ejecuciones no se lanzaron desde el panel** ni contra el repo real. Motivo: una ejecución que escribe sube `code-mill/<id>` al remoto, y el proyecto de referencia era de solo lectura. Su repo tiene además workflows que se disparan con un push a cualquier branch (`PushPR.yml`, `issueprogresslabel.yml`). Lo probado es lo que el panel no cubre (qué hace el motor dentro del sandbox); el camino panel → runner ya lo cubrió la fase 12.
- **El proyecto de referencia no quedó registrado en el panel**: habría sido entrar al panel de otra persona con su cuenta y dejar un proyecto capaz de subir branches a ese repo. Los valores están en los pasos manuales.
- **Los hooks se probaron con una copia del repo a la que se le agregó un commit con hooks de prueba**, porque el único hook del proyecto nunca se dispara sin MCP. La copia vive en la carpeta temporal de la sesión.
- **Se tocaron los adaptadores de los motores**, que no estaba en las tareas (punto 1 de arriba).
- No se probó instalar Java para los servicios, ni generar el bundle de la app móvil.

### Lo que la fase siguiente necesita saber

- Los padres usan Claude. La barra exige que el prompt de rol siga siendo lo primero del prompt: la fase 15 no debe anteponerle nada.
- El prompt de una ejecución de flujo tendrá más texto entre el rol y el pedido (insumos, nota de salida estructurada). Con un padre de barra todo eso llega a la skill como argumentos; funcionó con las notas actuales de `buildRunPrompt`.
- `/movil-orquestador` empieza por leer una tarea de Jira y una referencia de Figma. En el sandbox no hay ninguna de las dos: un padre para la app móvil tiene que recibir el requerimiento completo en el pedido y decirle a la skill que se salte esos dos pasos. No se probó.
- Las skills orquestadoras escriben sus specs en el repo (`specs/web/<NNN>/`), numeradas. Dos requerimientos en paralelo pueden tomar el mismo número; se resuelve al mezclar los branches, fuera de code-mill.
- El costo de un paso con orquestador es varias veces el de un paso que delega (1,50 contra 0,43 USD para la misma función). Conviene reservarlo para features de verdad.
- Los commits salen con autor `agent <agent@<sandbox>…>` y Claude Code les agrega su línea `Co-Authored-By`.
- El orquestador recortó fases por su cuenta en la primera prueba (dijo "sin interfaz, no hace falta"). El prompt del padre ahora pide dejarlas en su forma mínima y anotarlo; en la segunda prueba las recorrió todas.

### Prueba manual pendiente

Hace falta el panel con el código nuevo, un runner real y decidir antes el punto 3.

1. Levantar el código nuevo: `docker compose up -d --build`; `pnpm build` si el runner corre compilado. Cargar los seeds nuevos en la base que ya existe: `pnpm db:seed`. En **Agentes** deben aparecer `padre-desarrollo` y `padre-orquestador-web`, y en **Skills**, `preparar-node` con su adjunto `scripts/instalar-node.sh`.
2. Abrir **Proyectos** y **Nuevo proyecto**: debe verse el aviso "Registrar un proyecto es confiar en su contenido", bien separado del resto, en tema claro y oscuro.
3. **Antes de registrar el repo real**, decidir qué pasa en GitHub con un branch `code-mill/<id>` nuevo: sus workflows `PushPR.yml` e `issueprogresslabel.yml` corren con un push a cualquier branch que no sea `main`. Si no se quiere eso, probar primero contra una copia del repo en otra cuenta.
4. Registrar el proyecto: branch base `feature/mvp-v1`; branches prohibidos `DEV`, `QA`, `PRD`; rutas protegidas `.github/` (y, si se quiere seguir su `CLAUDE.md`, `infra/`, `apps/mobile/ios/`, `apps/mobile/android/` y `apps/mobile/scripts/`); red permitida `nodejs.org`, `repo.yarnpkg.com`, `registry.yarnpkg.com`.
5. Arrancar el runner (`pnpm runner`, `RUNNER_DRIVER=sbx`). En **Nueva ejecución**, con `padre-desarrollo`, ese proyecto y **sin** marcar "Escribe en un branch": «Delega en el agente web-security-reviewer la revisión de apps/web/src/domain/formato/index.ts». En el log debe verse un `tool_use` de `Agent` con ese `subagent_type`, y el primer evento debe llevar `mcpServers: []`.
6. Marcando "Escribe en un branch", con `padre-desarrollo`: un cambio pequeño en `apps/web`. Debe terminar `Terminada`, con el evento "Push", el branch `code-mill/<id>` en el remoto y `DECISIONES.md` adjunto. Unos 6 minutos.
7. Opcional, lo mismo con `padre-orquestador-web`: el log no muestra un `tool_use` de `Skill` para `web-orquestador` (la expande el motor), sí los de `speckit-*` y los `Agent`. Unos 10 minutos y 1,50 USD.
8. Comprobar que un agente ya no ve conectores: una ejecución de `agente-question` con el pedido «¿Tienes alguna herramienta cuyo nombre empiece por mcp__? Lista los nombres» debe responder que ninguna.
9. Al final, `sbx ls` no debe mostrar sandboxes `cm-`.

Si todo pasa, cambiar el estado de la fase a "Terminada" en `docs/fases/README.md`.

### Prueba manual del 4 dic 2026

Solo se comprobó el cierre de MCP: las ejecuciones reales de las pruebas registran `mcpServers: []`. **Sigue pendiente** todo lo demás de la prueba manual: los agentes padre sobre el proyecto de referencia, que depende de decidir qué hacer con sus workflows.

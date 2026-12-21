# Proyectos que traen sus propios agentes y skills

Un proyecto puede traer agentes y skills de Claude Code (`.claude/agents`, `.claude/skills`, hooks en `.claude/settings.json`). En code-mill no se copian ni se registran: llegan al sandbox con el clon del repo. Lo que se configura en el panel es un **agente padre**, que recibe el pedido y hace trabajar a los del proyecto.

Esta guía dice cómo escribir un agente padre y qué se puede invocar. Todo lo que afirma se observó con ejecuciones reales sobre el proyecto de referencia (fase 13), con `sbx` v0.55.0, Claude Code 2.1.335 y Codex 0.173.0. Si cambias de versión, repite las pruebas de la última sección.

## Registrar un proyecto es confiar en su contenido

Los agentes, skills, hooks y scripts del repo se ejecutan dentro del sandbox con permisos omitidos, y pueden usar la red que el proyecto permita. Un hook del repo corre sin que nadie lo pida, con cada herramienta que use el motor. Por eso solo un `admin` registra proyectos (regla 12), y solo debe registrar repos cuyo contenido controla. La pantalla Proyectos lo recuerda.

Lo que protege al resto: el sandbox no tiene credenciales de git, solo tiene los secretos que un MCP del agente necesite (el token de una API externa del agente no entra: el motor ve un marcador) y esos servidores MCP (ninguno por defecto), solo alcanza los hosts de la lista de red, y lo único que sale de él es el branch `code-mill/…`, que pasa las dos barreras del push.

## Qué se puede invocar

| Lo que trae el proyecto | Claude | Codex |
|---|---|---|
| Agente de `.claude/agents` | **Sí.** Herramienta `Agent` con su nombre en `subagent_type`. Hereda las reglas y las herramientas que declara el archivo | No lo conoce. Lee el archivo y lo sigue, él mismo o con un subagente genérico suyo |
| Skill que el modelo puede invocar | **Sí.** Herramienta `Skill` con su nombre | No está registrada. Lee su `SKILL.md` y lo sigue |
| Skill con `disable-model-invocation: true` | Con `Skill`, **no**: da error. **Sí** con la barra, si `/nombre-de-la-skill` es lo primero del prompt de rol | No tiene ese candado: la lee y la sigue como cualquier archivo |
| Hooks de `.claude/settings.json` | **Corren**, también dentro de los subagentes | No los ejecuta |
| Preguntar a la persona | No existe `AskUserQuestion` en modo headless | No pregunta |
| Servidores MCP (Jira, Figma) | Ninguno | Solo los que declare el agente del panel |

Con Codex los agentes y skills del proyecto son solo documentos: funciona para tareas sencillas, pero no hay nombres, herramientas restringidas por agente, hooks ni candados. **Un agente padre que dependa de los agentes del proyecto debe usar Claude.**

En el log de la ejecución se ve así:

- Delegación: `tool_use` de `Agent` con `subagent_type`. Las herramientas que usa el subagente aparecen a continuación, y su informe vuelve como `tool_result`.
- Skill: `tool_use` de `Skill` con el nombre, y `Launching skill: …` como resultado.
- Skill bloqueada: el `tool_result` es un error que termina con «it is reserved for explicit user invocation».
- Skill lanzada con la barra: no hay `tool_use`; el motor empieza directamente por los pasos de la skill.

## Las dos formas de un agente padre

### 1. El padre que delega

El ejemplo de esta forma, `padre-desarrollo`, se retiró de `seeds/` el 9 dic 2026. Su rol sigue en el historial de git: `git show fcebc8f:seeds/agents/padre-desarrollo/ROLE.md`.

El prompt de rol explica cómo trabajar y deja que el modelo elija los agentes del proyecto según el pedido. Sirve para cualquier proyecto y para pedidos pequeños o medianos. No puede lanzar las skills bloqueadas, y no debe imitarlas leyendo su archivo: Claude Code se lo prohíbe expresamente y el proyecto las reservó para una persona.

En la prueba, un pedido de una función con su prueba unitaria acabó en un commit del agente `web-desarrollador` del proyecto, con las cuatro verificaciones pasadas: 6 minutos y 0,43 USD con `sonnet`.

### 2. El padre que lanza una skill con la barra (`padre-orquestador-web`)

Las skills orquestadoras de un proyecto suelen estar bloqueadas para el modelo. Para usarlas, el prompt de rol **empieza** con la barra y el nombre de la skill:

```text
/web-orquestador Encargo automático de code-mill. Lee estas reglas enteras antes de empezar…
```

Claude Code expande la skill y le pasa como argumentos todo lo que sigue: el resto del prompt de rol, las notas que agrega code-mill y el pedido. Es un agente por skill: para otra skill se crea otro agente padre.

- Solo funciona con Claude, y solo si la barra es el primer carácter del prompt de rol.
- Quien escribe el pedido no puede lanzar una skill así: el pedido nunca queda al comienzo del prompt. Qué skill se lanza lo decide el administrador que escribió el agente.
- No uses esta forma con skills que publican o despliegan. En el proyecto de referencia están bloqueadas justamente las que suben a TestFlight o actualizan servicios en la nube; dentro del sandbox fallarían por falta de credenciales, pero no hay motivo para intentarlo.

Hay tres en `seeds/agents/`: `padre-orquestador-web`, `padre-orquestador-movil` y `padre-orquestador-api`. Su primera línea lleva además la marca `MODO AUTÓNOMO`, que activa el apartado del mismo nombre en las skills del proyecto de referencia; el resto del rol repite esas reglas, así que también funcionan con una skill que no tenga ese apartado. Sirven sueltos o como paso de un flujo (ver [el flujo de desarrollo](../fases/flujo-desarrollo-jira.md)): dentro de un flujo el encargo es el plan del sistema que traen las salidas de otros pasos, y si llegan observaciones de una Revisión corrigen sin volver a recorrer la skill.

En la prueba, el mismo pedido recorrió las siete fases de la skill, con seis skills de spec-kit y cuatro agentes del proyecto, y dejó seis commits: 9 minutos y 1,50 USD.

Los dos agentes están en `seeds/agents/` y se cargan en una base nueva. En una base que ya tiene datos, `pnpm db:seed --project <nombre>` crea en ese proyecto los que falten (sin `--project` ni `SEED_PROJECT` solo vale si la base tiene un único proyecto).

## Qué debe decir el prompt de rol

Los agentes y skills de un proyecto están escritos para una persona sentada delante. El padre tiene que corregir cuatro cosas. Los textos probados están en el rol de `padre-desarrollo` (en el historial de git, ver arriba) y en `seeds/agents/padre-orquestador-*/ROLE.md`.

**Nadie responde.** La herramienta para preguntar no existe en modo headless. Un modelo al que se le pide preguntar no se bloquea: termina la ejecución con la pregunta escrita en su respuesta, y nadie la contesta. El padre debe decir que no hay nadie, que decida la opción más conservadora que cumpla el pedido, que siga, y que anote cada decisión en `/home/agent/artifacts/DECISIONES.md` (queda adjunto a la ejecución). Y debe pedirle que repita esa regla a cada subagente, porque el subagente no ve el prompt del padre. Conviene separar las decisiones que no le tocan (dependencias nuevas, contratos, rutas prohibidas) y mandarlas a una sección «Pendiente de una persona».

**El branch ya existe.** Las skills orquestadoras suelen empezar creando un worktree y una rama propia. En code-mill el trabajo solo sale por el branch `code-mill/…` que ya está activo: lo que quede en otra rama o en un worktree se pierde. El padre debe prohibir crear ramas y worktrees.

**Hay que hacer commit.** Los proyectos suelen decir «no hagas commits salvo que el usuario lo pida». El padre debe decir que este encargo lo pide, y que lo que quede sin commit se pierde.

**Jira y Figma solo llegan por el agente del panel.** El repo no puede traer servidores MCP (`.mcp.json` se ignora), pero un agente del proyecto que declara herramientas `mcp__<servidor>__*` **sí las recibe** si el agente padre del panel declara un servidor MCP con ese mismo nombre: así trabaja `jira-gestor` del proyecto de referencia (`mcp__atlassian__*`) bajo un padre con el servidor `atlassian`, y el hook del proyecto que limita la escritura a ese agente corre. Sin ese servidor, el agente arranca sin herramientas y lo dice («no tengo ninguna herramienta de Jira»); no falla ni inventa. Los conectores de la cuenta de Claude (`mcp__claude_ai_*`, por ejemplo Figma) no existen nunca en el sandbox: el diseño se lee por API (`leer-figma`) y se pasa como archivos. Un padre sin MCP debe decir que no se lancen agentes para eso y que se anote lo que quedó sin hacer fuera del repositorio.

Además:

- Los agentes de un proyecto suelen decir «solo se lanza cuando el usuario lo pide». El modelo lo lee y lo respeta: el padre debe aclarar que el encargo es ese pedido.
- «No instales dependencias» se lee como «no corras `yarn install`»: con esa frase en el padre, una prueba terminó sin instalar nada y sin correr ninguna verificación. El padre debe distinguir instalar lo que fija el archivo de bloqueo (permitido, no cambia el repo) de agregar o actualizar paquetes (no permitido).
- Pide que el padre corra él mismo las verificaciones al final y mire la salida, en vez de creer el informe de un subagente.

## Qué hay dentro del sandbox

La imagen de los dos motores trae `git`, `bash`, `python3`, `jq`, `curl`, `rg`, `gh`, `make`, `tar`, `unzip` y `sudo` sin contraseña. **No trae Node, npm, yarn, pnpm, Java, Maven, Ruby ni compilador de C.** El usuario es `agent`; el repo queda en la misma ruta que tiene en el host del runner.

**Java.** La skill `preparar-java` (`seeds/skills/preparar-java`) instala un JDK (Corretto) y Maven en la carpeta de usuario y deja `java`, `mvn` y `mvn25` en el `PATH`, con un sustituto de `/usr/libexec/java_home` para los proyectos que escriben sus comandos para macOS. Tarda unos 15 segundos.

**Node.** La skill `preparar-node` (`seeds/skills/preparar-node`) lo instala en la carpeta de usuario y deja `node`, `npm`, `yarn` y `pnpm` en el `PATH`. Asígnala al agente padre. Tarda unos 5 segundos.

**Red.** El proyecto necesita estos hosts en su lista de red:

| Host | Para qué |
|---|---|
| `nodejs.org` | Descargar Node |
| `repo.yarnpkg.com` | Que `corepack` baje la versión de Yarn que fija el proyecto |
| `registry.yarnpkg.com` | Paquetes, con Yarn |
| `registry.npmjs.org` | Paquetes, con npm o pnpm |
| `corretto.aws` | Descargar el JDK |
| `archive.apache.org` | Descargar Maven |
| `repo.maven.apache.org` | Dependencias y plugins de Maven |

Un host que falta responde 403. `sbx policy log <sandbox>` muestra qué se bloqueó mientras el sandbox existe.

**Hooks del proyecto.** Corren con las herramientas de la lista de arriba. Un hook que llame a un programa que no está (por ejemplo `node`, antes de instalarlo) falla sin bloquear y sin avisar: la herramienta se ejecuta igual y nadie ve el error. Si un proyecto usa un hook como barrera, comprueba que sus programas existan en el sandbox. Un hook cuyo `matcher` apunta a herramientas MCP no se dispara nunca, porque en el sandbox no hay MCP.

**MCP.** Los motores solo cargan los servidores MCP que declara el agente del panel (remotos, con Claude): ni los conectores de la cuenta de Claude del host, ni la pasarela MCP de Docker, ni un `.mcp.json` del repo. Ver «Motores sin MCP» en `arquitectura.md`.

## Medidas con el proyecto de referencia

Sandbox de 4 GB y 2 CPU, Mac de 32 GB. El proyecto es un monorepo con una web (React + Vite), una app móvil (React Native) y servicios Java.

| Paso | Web | Móvil |
|---|---|---|
| `yarn install --immutable` | 17 s, 255 MB en disco | 22 a 30 s, 453 MB |
| `typecheck` | 4 s | 7 s |
| `lint` | 14 s | 8 s |
| Pruebas unitarias | 98 s | **No caben en 4 GB.** Con 8 GB: 10 min 38 s y 4,2 GB de memoria |
| `build` | 4 s | No aplica |

- Todo lo de la web cabe en 4 GB (máximo observado, 2 GB).
- Las pruebas de la app móvil agotan los 4 GB y el proceso muere a los 6 minutos. Para trabajar en la app móvil, el runner necesita `RUNNER_SANDBOX_MEMORY=8g`, o el padre debe correr solo las pruebas de lo que tocó (`yarn test <ruta>`). La memoria es del runner, no del proyecto: subirla afecta a todos sus sandboxes.
- Los servicios Java se compilan y prueban con la skill `preparar-java` (Corretto 25 y Maven 3.9.9 en 12 s; `mvn verify` de todo `services/`, 3.081 pruebas, en 2 min 23 s y 1,4 GB, dentro de los 4 GB). Hosts: `corretto.aws`, `archive.apache.org` y `repo.maven.apache.org`. Medido el 7 dic 2026.
- iOS y Android no se compilan dentro del sandbox.
- Nada de lo instalado sobrevive: cada ejecución parte de un sandbox nuevo y vuelve a instalar.

## Antes de usar un agente padre con un proyecto nuevo

1. Registra el proyecto con su branch base, sus branches prohibidos, sus rutas protegidas y la lista de red de la tabla de arriba.
2. Lee su `CLAUDE.md`, la lista de `.claude/agents` y el frontmatter de cada skill: cuáles tienen `disable-model-invocation: true` y cuáles publican o despliegan.
3. Lee `.claude/settings.json`: qué hooks hay y qué programas usan.
4. Lanza desde el panel, **sin** marcar «Escribe en un branch», un pedido que obligue a delegar («delega en el agente X la revisión del archivo Y») y mira en el log el `tool_use` de `Agent`.
5. Lanza un pedido pequeño marcando «Escribe en un branch» y comprueba el evento «Push», el archivo `DECISIONES.md` adjunto y que las verificaciones del proyecto corrieron de verdad.

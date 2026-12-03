# Fase 0. Descubrimiento y validación

## Objetivo

Confirmar, antes de escribir código de producto, cómo está configurada la app de Slack que ya existe y que Docker Sandboxes (`sbx`) se comporta como asume la arquitectura.

## Requisitos previos

- Mac con Apple silicon y macOS 14 o superior.
- Acceso de administrador al espacio de Slack "Pruebas Agente Autonomo".
- Claude in Chrome con permiso para `api.slack.com` y `app.slack.com`.
- Sesiones activas de Claude Code y de Codex en el host.

## Tareas

### Slack (con Claude in Chrome, solo lectura)

- [x] Abrir la app existente en `api.slack.com/apps` y registrar: nombre de la app y del bot, si Socket Mode está activo, permisos del bot (scopes), eventos suscritos, canales donde está instalado.
- [x] Comparar con lo que necesita code-mill: `app_mentions:read`, `chat:write`, `files:write`, `channels:history`, `groups:history`, evento `app_mention` y eventos `message.channels` para respuestas en hilo. Anotar lo que falta.
- [x] Decidir: reutilizar la app como primer agente tal cual, o renombrarla a `agente-question`.
- [x] Los tokens (`xoxb-…` y `xapp-…`) no se leen desde el navegador ni se pegan en el chat. El usuario los copia a `.env` cuando se necesiten en la fase 9.

### Docker Sandboxes (a mano en la terminal)

- [x] Instalar `sbx` y ejecutar `sbx policy init` eligiendo la política más restrictiva.
- [x] Configurar credenciales en el host: `/login` de Claude desde un sandbox y `sbx secret set openai --oauth` para Codex.
- [x] Probar el ciclo completo sobre un repo de ejemplo:
  - `sbx create --name prueba --clone claude <ruta>`
  - `sbx exec prueba -- claude -p "<pregunta>" --output-format stream-json --dangerously-skip-permissions`
  - `sbx rm --force prueba`
- [x] Repetir con Codex (`codex exec --json …`).
- [x] Copiar una skill de prueba a la carpeta de usuario del sandbox con `sbx cp` y comprobar que cada motor la carga. Anotar la ruta exacta para cada motor.
- [x] Medir cuánto tarda crear un sandbox y cuánta memoria usa; anotar cuántos caben a la vez en el Mac.
- [x] Confirmar que `sbx ls --json` sirve para detectar sandboxes huérfanos.

## Fuera de alcance

Cualquier código del producto. Crear apps de Slack nuevas.

## Criterio de terminado

Las "Notas de cierre" contienen la configuración de Slack encontrada, la decisión sobre la app existente, y los comandos de `sbx` que funcionaron tal cual junto con cualquier diferencia respecto a `docs/arquitectura.md` (que se corrige en el mismo cambio).

## Cómo verificar

Otra persona puede repetir los comandos anotados y obtener una respuesta de cada motor desde un sandbox.

## Notas de cierre

Fase cerrada el 3 de diciembre de 2026.

### Slack: configuración encontrada (3 de diciembre de 2026, solo lectura)

Única app del espacio "Pruebas Agente Autonomo" (`T0C9NGV6CKU`):

| Dato | Valor |
|---|---|
| App | Agente LLM, App ID `A0C9HK1L4AZ`, no distribuida |
| Bot | display name y username `agente`, siempre en línea |
| Socket Mode | Activo, sin Request URL |
| App-Level Token | Uno, `socket-mode`, con `connections:write` |
| Scopes del bot | `app_mentions:read`, `channels:history`, `chat:write`, `files:write` |
| Scopes de usuario | Ninguno |
| Eventos del bot | `app_mention`, `message.channels` |
| Interactividad | Activa según el manifiesto; sin shortcuts ni slash commands |
| Canales con el bot | Solo `#agente-poc` (`C0C9LQHURJS`, público) |
| Rotación de tokens | Desactivada |

Manifiesto tal como está hoy:

```yaml
display_information:
  name: Agente LLM
features:
  bot_user:
    display_name: agente
    always_online: true
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - channels:history
      - chat:write
      - files:write
  pkce_enabled: false
settings:
  event_subscriptions:
    bot_events:
      - app_mention
      - message.channels
  interactivity:
    is_enabled: true
  org_deploy_enabled: false
  socket_mode_enabled: true
  is_mcp_enabled: false
  token_rotation_enabled: false
  app_level_token_rotation_enabled: false
```

### Slack: comparación con lo que necesita code-mill

| Requisito | Estado |
|---|---|
| `app_mentions:read`, `chat:write`, `files:write`, `channels:history` | Presentes |
| `groups:history` | Falta |
| Eventos `app_mention` y `message.channels` | Presentes |
| Evento `message.groups` | Falta |
| Socket Mode y token de app con `connections:write` | Presentes |

Lo que falta solo afecta a canales privados. Hoy el bot no está en ninguno, así que la fase 9 puede arrancar sin tocar la app. Agregar `groups:history` y `message.groups` obliga a reinstalar la app en el espacio; se hace el día que un proyecto use un canal privado.

Sin confirmar: si la casilla del Messages Tab que permite escribirle al bot por mensaje directo está marcada. No afecta, porque code-mill solo atiende menciones en canales.

### Slack: decisión sobre la app existente

Decidido y confirmado por el usuario: se reutiliza la app tal cual como primer agente en la fase 9, sin renombrarla. En la fase 10 se renombra a `agente-question` (nombre de la app y del bot) y se crea una app nueva para `agente-fabric`. Renombrar no cambia tokens ni App ID.

Los tokens no se leyeron. El usuario copia `xoxb-…` y `xapp-…` a `.env` en la fase 9.

### Docker Sandboxes: entorno probado

Mac con Apple silicon, 32 GB de RAM, 10 núcleos, macOS 27.2. `sbx` v0.55.0. Dentro del sandbox: Claude Code 2.1.335 y Codex 0.173.0, usuario `agent`, carpeta de usuario `/home/agent`.

### Docker Sandboxes: comandos que funcionaron

Preparación, una sola vez por host:

```sh
brew trust docker/tap
brew install docker/tap/sbx
sbx login                      # OAuth de Docker en el navegador; obligatorio
sbx policy init deny-all       # la política más restrictiva
```

Credenciales de Claude, una sola vez por host (necesita terminal interactiva):

```sh
sbx run --name prueba          # abre Claude Code dentro del sandbox
# dentro: /login, completar el flujo, /exit
sbx secret ls                  # debe mostrar: (global) service anthropic (oauth configured)
```

El login queda guardado en el host como secreto global: un sandbox creado después responde sin repetirlo.

Credenciales de Codex, una sola vez por host:

```sh
sbx secret set openai --oauth  # abre el navegador; expira si no se completa en unos minutos
sbx secret ls                  # debe mostrar: (global) service openai (oauth configured)
```

Solo quedan en el host los tokens de OpenAI, en el llavero de macOS.

Ciclo de una ejecución con Claude, desde la carpeta del repo en el host:

```sh
sbx --no-input create --no-progress --name prueba --clone --skills=off --memory 4g --cpus 2 claude .
sbx exec prueba mkdir -p /home/agent/.claude/skills
sbx cp <carpeta-de-la-skill> prueba:/home/agent/.claude/skills/<nombre-de-la-skill>
sbx exec prueba claude -p "<pregunta>" --output-format stream-json --verbose --dangerously-skip-permissions </dev/null
git fetch sandbox-prueba       # trae al repo del host las ramas que creó el agente
sbx --no-input rm --force prueba
```

Resultado: Claude leyó el repo, usó la skill de prueba (aparece en `skills` del evento `init` y como llamada a la herramienta `Skill`), creó una rama con un commit y esa rama llegó al host con `git fetch`.

Ciclo de una ejecución con Codex, igual salvo el motor, la ruta de skills y el comando:

```sh
sbx --no-input create --no-progress --name prueba-codex --clone --skills=off --memory 4g --cpus 2 codex .
sbx exec prueba-codex mkdir -p /home/agent/.agents/skills
sbx cp <carpeta-de-la-skill> prueba-codex:/home/agent/.agents/skills/<nombre-de-la-skill>
sbx exec prueba-codex codex exec --json --dangerously-bypass-approvals-and-sandbox "<pregunta>" </dev/null
git fetch sandbox-prueba-codex
sbx --no-input rm --force prueba-codex
```

Resultado: Codex leyó el repo, leyó la skill de prueba y devolvió su texto, creó una rama con un commit y esa rama llegó al host. Codex no tiene un evento que liste las skills cargadas; se ve que la usó porque ejecuta `cat` sobre su `SKILL.md`.

### Docker Sandboxes: diferencias respecto al plan

- **`sbx login` es obligatorio.** Sin sesión de Docker, `sbx ls` y `sbx policy` fallan. El plan no lo mencionaba.
- **`sbx cp` no puede escribir en la carpeta de skills por defecto.** `sbx` monta ahí su propio almacén de skills en solo lectura. Hay que crear el sandbox con `--skills=off`, crear la carpeta con `mkdir -p` y entonces copiar.
- **Rutas de skills.** Claude: `/home/agent/.claude/skills/<skill>/SKILL.md`. Codex: `/home/agent/.agents/skills/<skill>/SKILL.md`.
- **`--verbose` es obligatorio** con `claude -p --output-format stream-json`.
- **Redirigir la entrada con `</dev/null`.** Sin eso `claude -p` espera 3 s por datos de entrada y avisa.
- **Cancelar es `sbx rm --force`, no matar `sbx exec`.** Al matar el `sbx exec` del host, el proceso sigue vivo dentro del sandbox. `sbx rm --force` lo corta en menos de 1 s y el `sbx exec` pendiente termina con código 137.
- **`--clone` parte de un repo que ya existe en el host.** El runner necesita una copia local del repo del proyecto. Las ramas del agente vuelven con `git fetch sandbox-<nombre>`; al eliminar el sandbox se pierden las que no se hayan traído, y el remoto `sandbox-<nombre>` desaparece solo.
- **Con `deny-all` cada sandbox solo alcanza al proveedor de su motor.** Desde un sandbox de Claude, `api.anthropic.com` responde y `github.com`, `registry.npmjs.org`, `api.openai.com` y `slack.com` devuelven 403. No hizo falta permitir a mano el dominio del motor. La lista de red de cada proyecto se agrega con `sbx policy allow network <host> --sandbox <nombre>`. `sbx policy log <nombre>` muestra lo permitido y lo bloqueado.
- **Los sandboxes inactivos se detienen solos** a los pocos minutos. `sbx exec` los vuelve a arrancar y conservan sus archivos.
- **La imagen ya trae los motores sin permisos.** `~/.claude/settings.json` viene con `bypassPermissions` y `~/.codex/config.toml` con `approval_policy = "never"`.
- **Codex puede emitir eventos `error` que no son fallos.** En una prueba la conexión con OpenAI se cortó, Codex emitió `error` con "Reconnecting... 1/5", reintentó solo y terminó bien con `turn.completed`; esa ejecución tardó 3 min 15 s. El adaptador debe tratar como fallo solo `turn.failed` o un código de salida distinto de cero.
- **La imagen de Codex no trae Node.** Codex no pudo ejecutar el JavaScript del repo de ejemplo. Lo que cada proyecto necesite instalar queda para la fase 7.
- **Códigos de salida.** `sbx exec` devuelve el código del comando; 125 si el sandbox no existe.

### Docker Sandboxes: tiempos y capacidad

| Medida | Valor |
|---|---|
| Crear el primer sandbox de un motor (descarga la imagen) | 50 a 60 s |
| Crear un sandbox con la imagen ya descargada | 5 s |
| Eliminar con `sbx rm --force` | Menos de 1 s |
| Respuesta de Claude a una pregunta sobre el repo | 11 s en total |
| Respuesta de Codex a una pregunta que usa la skill | 4 s en total |
| Memoria en el host por sandbox en reposo | 0,6 a 0,9 GB |
| Memoria en el host por sandbox con 1,5 GB ocupados dentro | 1,4 a 1,6 GB |
| Disco de las dos imágenes (Claude y Codex) | 3,2 GB |

Cada sandbox es un proceso `docker-docklet` propio en el host. Su memoria crece con el uso hasta el tope de `--memory`. Sin `--memory`, cada sandbox toma por defecto el 50 % de la RAM del host, así que el runner debe fijarlo siempre.

Se probaron 5 sandboxes a la vez, con 4 GB y 2 CPU cada uno, sin problemas. Estimación para este Mac de 32 GB: 4 ejecuciones simultáneas como valor inicial de concurrencia y 6 como máximo, que en el peor caso ocuparían 24 GB.

### Docker Sandboxes: sandboxes huérfanos

`sbx ls --json` sirve: devuelve por sandbox `name`, `id`, `agent`, `status` (`running` o `stopped`), `memory`, `created_at` y `last_used_at`. El runner puede nombrar cada sandbox con el identificador de la ejecución y eliminar los que no correspondan a una ejecución activa.

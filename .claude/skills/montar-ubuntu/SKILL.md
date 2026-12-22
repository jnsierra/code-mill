---
name: montar-ubuntu
description: Monta code-mill en un Ubuntu (el Amazon WorkSpace u otro equipo de destino) siguiendo docs/guias/montar-en-ubuntu.md, o revisa en qué quedó una instalación a medias. Úsala cuando pidan instalar, montar, desplegar o levantar code-mill en Ubuntu o Linux, o diagnosticar por qué no arranca ahí el plano de control o el runner.
argument-hint: "[comprobar | control | runner | servicio]"
---

# Montar code-mill en Ubuntu

Se corre **en el Ubuntu de destino**, con Claude Code abierto en la raíz del repo ya clonado. Esta carpeta es lo único de `.claude/` que está en git (se agregó con `git add -f`): un archivo nuevo de la skill también hay que agregarlo así. La guía es `docs/guias/montar-en-ubuntu.md`: léela entera antes de empezar; esta skill la recorre, no la repite. Si la guía y esta skill no coinciden, manda la guía y se corrige la skill.

Sin argumento, recorre todo desde donde esté. Con argumento, solo esa parte: `comprobar` (nada más el diagnóstico), `control` (pasos 2 a 5), `runner` (pasos 6 y 7), `servicio` (systemd).

## Reglas

- **No leas ni muestres** `.env`, `.env.runner`, `.env.aws` ni nada bajo `~/.config/com.docker.sandboxes`. Para saber si una variable tiene valor, usa `comprobar-host.sh`.
- Ningún secreto pasa por la conversación: contraseñas, la clave maestra, el token del runner, las credenciales de los motores y el token de Docker los escribe la persona en su terminal (`! <comando>`) o en un editor. No los pidas en el chat.
- La salida de `sbx secret` puede traer parte de un valor: no la copies a la conversación ni a un documento.
- Todo lo que lleva `sudo`, instala paquetes o cambia grupos se **confirma antes**, diciendo el comando exacto. No lo des por aprobado de un paso al siguiente.
- No cambies `docker-compose.yml` para publicar el puerto fuera de `127.0.0.1`, ni la política de red de `sbx` a otra cosa que `deny-all`. Exponer el panel es la fase 11, no esta skill.
- No actives `RUNNER_RECORDING=1`: grabar exige macOS.
- Si estás en macOS (`uname -s` dice `Darwin`), no instales nada: di que la skill es para el Ubuntu y ofrece repasar la guía.

## Pasos

### 1. Diagnóstico

```sh
.claude/skills/montar-ubuntu/scripts/comprobar-host.sh
```

Solo lee. Resume qué está `OK`, qué `FALTA` y qué es `AVISO`, y de ahí sale el plan: sigue solo con lo que falte.

**La decisión es KVM.** Si falta, dilo antes de instalar nada: el plano de control se monta igual, pero las ejecuciones reales necesitan un runner en otra máquina o quedarse en `RUNNER_DRIVER=fake`. Pregunta cuál de las opciones de «Sin KVM» quiere la persona; no elijas por ella.

### 2. Herramientas (guía, paso 2)

Instala solo lo que el diagnóstico marcó: paquetes base, Docker (con `SBX=1` solo si hay KVM), grupos `docker` y `kvm`, Node 22 y Corepack. Tras cambiar grupos la persona tiene que **cerrar sesión y volver a entrar**: detente ahí y dilo; al volver, corre otra vez el diagnóstico.

### 3. Dependencias y `.env` (pasos 3 y 4)

```sh
pnpm install
.claude/skills/montar-ubuntu/scripts/preparar-env.sh <correo del administrador>
```

Pide el correo a la persona. El script genera las contraseñas y la clave maestra sin mostrarlas y no pisa un `.env` que exista. Recuérdale guardar `SECRETS_MASTER_KEY` fuera del equipo.

Si va a traer la base del Mac, **no generes una clave maestra nueva**: tiene que poner en `.env` la del Mac (ver «Traer los datos del Mac» en la guía).

### 4. Plano de control (paso 5)

```sh
docker compose up -d --build
curl -f http://localhost:3100/health
```

Arrancar `app` escribe en la base (migra, crea el administrador, carga `seeds/`). Si `/health` no responde, lee `docker compose logs --tail 80 app` y corrige la causa. Di cómo se abre el panel: navegador del propio equipo o túnel SSH.

### 5. `sbx` (paso 6, solo con KVM)

Estos comandos piden datos por teclado; los corre la persona:

```sh
sbx login
sbx policy init deny-all
sbx run --name prueba            # Claude: dentro, /login, completar el flujo y /exit; después sbx rm prueba
sbx secret set openai --oauth    # Codex: abre el navegador
```

Es el login OAuth de las suscripciones de Claude y de ChatGPT, el mismo del Mac. No lo cambies por `sbx secret set anthropic` con una clave salvo que la persona lo pida.

Comprueba con el diagnóstico, no con `sbx secret ls` a la vista.

### 6. Runner (paso 7)

1. La persona crea el runner en la pantalla Runners y pone el token en `.env.runner` (0600). Puedes dejarle el archivo con todo menos el token: `RUNNER_TOKEN=` vacío y ella lo completa.
2. `RUNNER_DRIVER=sbx` solo con KVM y `sbx` listo; si no, `fake`, diciendo que nada se ejecuta de verdad.
3. Arráncalo en segundo plano con `pnpm runner` y lee su salida: debe decir que la política de red se comprobó y quedar pidiendo trabajo. Un error al arrancar nombra lo que falta.
4. Detén ese proceso antes de instalar el servicio.

### 7. Servicio (paso 7, «Dejarlo como servicio»)

Crea la unidad de systemd de usuario de la guía, con la ruta real del repo en `WorkingDirectory` y la de `pnpm` (`command -v pnpm`) en `ExecStart`. `loginctl enable-linger` lleva `sudo`: confirma.

### 8. Verificar y anotar

Recorre el paso 8 de la guía con la persona (la ejecución de prueba la lanza ella desde el panel). Al terminar:

- `sbx ls`: ningún sandbox `cm-`.
- Llena «Notas de la primera instalación» de `docs/guias/montar-en-ubuntu.md`: versión de Ubuntu, si hubo KVM, versión de `sbx` y todo lo que no salió como dice la guía. Corrige la guía en el mismo cambio.
- Si algo de la fase 11 quedó resuelto o decidido, márcalo en `docs/fases/11-linux-aws.md`.

Ningún identificador de cuenta, IP ni id de recurso va en esas notas.

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| `permission denied` al hablar con Docker | Grupo `docker` sin volver a entrar a la sesión |
| `app` se reinicia sola | `SECRETS_MASTER_KEY` vacía o distinta de la que cifró los secretos; o `ADMIN_PASSWORD` de menos de 12 caracteres |
| El panel no deja iniciar sesión desde otra máquina | Se abrió por IP o nombre sin TLS: la cookie lleva `Secure`. Usa el túnel SSH |
| El runner sale diciendo que la política de red no es denegar todo | `sbx policy init deny-all` |
| El runner no puede comprobar la política | `sbx` sin sesión (`sbx login`), sin KVM o usuario fuera del grupo `kvm` |
| Las ejecuciones fallan al clonar | Git del host sin acceso al repo del proyecto, o perfil de `RUNNER_GIT_ACCOUNTS` que falta |
| Una ejecución se queda en cola | Ningún runner conectado, o el proyecto pide un perfil de IA que ningún runner declara |
| Un flujo queda en `waiting_emulator` | Tiene un paso Grabación y no hay un runner de Mac con cupo de grabación |

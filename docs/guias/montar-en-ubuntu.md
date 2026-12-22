# Montar code-mill en Ubuntu

Guía paso a paso para levantar code-mill en un Ubuntu (por ejemplo, el Amazon WorkSpace). La skill de Claude Code que la recorre es `/montar-ubuntu` (`.claude/skills/montar-ubuntu/`).

> **Estado: sin probar en Ubuntu.** code-mill se ha corrido solo en macOS. Esta guía sale del código, de `.env.example` y de la documentación de Docker Sandboxes para Ubuntu (leída el 21 dic 2026). Lo que se descubra al recorrerla se anota en «Notas de la primera instalación», al final, y en la [fase 11](../fases/11-linux-aws.md), que sigue abierta: esta guía cubre el montaje en un solo equipo, sin TLS ni exposición a la red.

## Qué se monta y qué no

| Pieza | Dónde corre | En Ubuntu |
|---|---|---|
| Plano de control (`app` y `db`) | Docker Compose | Funciona igual que en el Mac |
| Runner | Proceso del host, fuera de Docker | Funciona; con sandboxes reales (`sbx`) **solo si el equipo tiene KVM** |
| Grabación (pasos Grabación) | Runner en un Mac con simulador de iOS | **No**: `RUNNER_RECORDING=1` con `sbx` exige macOS. Un flujo con Grabación queda en `waiting_emulator` hasta que un runner de un Mac la tome |

Lo que decide todo es el **paso 1**: si el equipo no tiene KVM, el plano de control se monta igual, pero las ejecuciones reales necesitan un runner en otra máquina (ver «Sin KVM»).

## Requisitos

- Ubuntu 24.04 o superior, de 64 bits (Intel, AMD o Arm). Los derivados (Mint, Pop!_OS) no están soportados por `sbx`.
- Un usuario con `sudo`.
- Salida a internet hacia: Docker (`login.docker.com`, `hub.docker.com`, `registry-1.docker.io`, `auth.docker.io`, `get.docker.com`), el registro de npm, el remoto de git de los proyectos, Slack (Socket Mode, solo saliente), los servicios de los motores y los hosts de la lista de red de cada proyecto.
- Para `sbx`: una cuenta de Docker y las credenciales de Claude y de Codex.
- Unos 8 GB de memoria libres por cada dos sandboxes simultáneos (cada uno usa `RUNNER_SANDBOX_MEMORY`, 4 GB por defecto), más el plano de control.

## Paso 1. Comprobar el equipo

```sh
lsb_release -ds            # Ubuntu 24.04 o superior
uname -m                   # x86_64 o aarch64
lsmod | grep kvm           # debe salir kvm_intel, kvm_amd, kvm_arm64 o kvm
ls -l /dev/kvm             # debe existir
```

Si `lsmod` no muestra nada: `sudo apt install -y cpu-checker && sudo kvm-ok`.

- **Hay KVM**: sigue toda la guía.
- **No hay KVM** (lo normal en un WorkSpace o en una instancia EC2 que no sea bare metal ni tenga virtualización anidada): sigue los pasos 2 a 5 y después lee «Sin KVM».

Con el repo ya clonado (paso 3), `.claude/skills/montar-ubuntu/scripts/comprobar-host.sh` hace estas comprobaciones y las de los pasos siguientes, sin cambiar nada.

## Paso 2. Instalar las herramientas

```sh
sudo apt update
sudo apt install -y git curl ca-certificates openssl

# Docker Engine con Compose y, de paso, sbx (paquete docker-sbx).
# Sin KVM, usa la variante sin SBX=1: curl -fsSL https://get.docker.com | sudo sh
curl -fsSL https://get.docker.com | sudo SBX=1 sh

# Usar Docker sin sudo, y KVM para los sandboxes.
sudo usermod -aG docker "$USER"
sudo usermod -aG kvm "$USER"      # solo si hay KVM

# Node 22 (el repo exige >=22 <23) y pnpm por Corepack.
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo corepack enable
```

**Cierra la sesión y vuelve a entrar** para que valgan los grupos `docker` y `kvm`. Después:

```sh
docker run --rm hello-world
docker compose version
node --version             # v22.x
```

La versión de pnpm la fija `packageManager` en `package.json`; Corepack la descarga la primera vez que se usa.

## Paso 3. Traer el repo

```sh
git clone <URL del repo de code-mill> ~/code-mill
cd ~/code-mill
pnpm install
```

El remoto es privado: el equipo necesita una llave SSH (o credenciales https) con acceso de lectura.

La skill `/montar-ubuntu` viene con el clon: `.claude/skills/montar-ubuntu/` está versionada (el resto de `.claude/` no). La carpeta puede llamarse distinto de `~/code-mill` según el remoto que se clone; donde la guía dice `~/code-mill`, es la raíz del repo.

## Paso 4. Configurar `.env`

```sh
cp .env.example .env
chmod 600 .env
```

Valores obligatorios (el archivo explica cada uno):

| Variable | Valor |
|---|---|
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` (solo letras y números) |
| `DATABASE_URL` | La misma contraseña dentro de la URL; solo la usan `pnpm dev`, las pruebas y `pnpm db:*` |
| `ADMIN_EMAIL` | El correo del primer administrador (superadmin) |
| `ADMIN_PASSWORD` | 12 caracteres o más: `openssl rand -base64 18` |
| `SECRETS_MASTER_KEY` | `openssl rand -base64 32`. **Guárdala fuera del equipo**: sin ella los secretos guardados no se recuperan |
| `PANEL_URL` | Vacía si el panel se abre en el mismo equipo. Va en los enlaces que se publican en Slack |

`.claude/skills/montar-ubuntu/scripts/preparar-env.sh <correo>` crea el `.env` con esos valores generados, sin mostrarlos (no pisa uno que ya exista).

`ADMIN_EMAIL` y `ADMIN_PASSWORD` solo se usan la primera vez, cuando la base no tiene usuarios.

## Paso 5. Levantar el plano de control

```sh
docker compose up -d --build
curl -f http://localhost:3100/health
```

Al arrancar, `app` aplica las migraciones, crea el primer administrador y, con la base vacía, carga `seeds/`. Si algo falla: `pnpm docker:logs`.

**Abrir el panel.** `app` publica el puerto solo en `127.0.0.1` y sin TLS, a propósito:

- En un WorkSpace u otro Ubuntu con escritorio: abre `http://localhost:3100` en el navegador **de ese equipo**.
- Desde otra máquina: un túnel SSH, `ssh -L 3100:127.0.0.1:3100 <usuario>@<equipo>`, y `http://localhost:3100` en la tuya.

No cambies el puerto a `0.0.0.0`: fuera de `localhost` la cookie de sesión lleva `Secure` y sin TLS el navegador no la envía, así que el panel no dejaría iniciar sesión. Exponerlo de verdad (proxy con TLS, `trustProxy`, `PANEL_URL`) es la fase 11.

Docker arranca solo con el sistema y los dos servicios tienen `restart: unless-stopped`: tras un reinicio del equipo vuelven sin hacer nada.

## Paso 6. Preparar `sbx` (solo con KVM)

```sh
sbx login                          # abre el navegador para entrar a Docker
sbx policy init deny-all           # el runner no arranca si la base no es denegar todo
```

Credenciales de los motores, con las **suscripciones** de Claude y de ChatGPT (login OAuth, como en el Mac; el procedimiento de origen está en «Host del runner» de [`../arquitectura.md`](../arquitectura.md)):

```sh
# Claude: necesita terminal interactiva.
sbx run --name prueba              # abre Claude Code dentro de un sandbox
# dentro: /login, completar el flujo en el navegador, /exit
sbx rm prueba

# Codex:
sbx secret set openai --oauth      # abre el navegador; expira si no se completa en unos minutos

sbx secret ls                      # (global) service anthropic y openai, los dos «oauth configured»
```

Los dos flujos abren un navegador: en un WorkSpace con escritorio se completan ahí mismo. En un equipo sin navegador no se ha probado; la alternativa es una clave o un token por teclado (`sbx secret set anthropic`, `sbx secret set openai`), que para Codex con una API key de plataforma tampoco está probada.

- Sin navegador: `sbx login --username <id de Docker> --password-stdin`, con un token de acceso personal de Docker (alcance de lectura) por la entrada estándar.
- **Dónde quedan las credenciales.** Con escritorio, en el llavero (GNOME Keyring o KDE Wallet). Sin un servicio de llavero en marcha, en un archivo bajo `~/.config/com.docker.sandboxes`, protegido solo por permisos: cualquier proceso de ese usuario puede leerlo. Usa un usuario dedicado para el runner.
- Antes de usar una suscripción de Claude o de ChatGPT en un equipo que atiende a varias personas, revisa que sus términos lo permitan; si no, usa claves de API (pendiente de la fase 11).
- Credenciales distintas por proyecto: [perfiles de IA](perfiles-ia.md).

## Paso 7. El runner

1. En el panel, pantalla **Runners** (superadmin): crea un runner y copia su token. Se muestra una sola vez.
2. Crea `.env.runner` en la raíz del repo (`chmod 600 .env.runner`):

   ```sh
   CODE_MILL_URL=http://127.0.0.1:3100
   RUNNER_TOKEN=<el token>
   RUNNER_CAPACITY=2
   RUNNER_DRIVER=sbx
   RUNNER_WORK_DIR=./data/runner
   ```

   El resto de variables (memoria y CPU de cada sandbox, carpetas de evidencias y de referencia, cuentas de git, perfiles de IA) están en `.env.example`. Las rutas de ejemplo son de macOS (`/Users/…`): en Ubuntu van bajo `/home/<usuario>/…`.
3. Git del host: el runner clona y sube con la configuración de git de ese usuario, o con la llave SSH del perfil que nombre el repo (`RUNNER_GIT_ACCOUNTS`, ver [cuenta de git](../requerimientos/cuenta-de-git.md)). Comprueba que `git ls-remote <URL del repo del proyecto>` responde sin pedir nada por teclado.
4. Arráncalo: `pnpm runner`. En la pantalla Runners debe verse conectado.

**Para probar la cola sin `sbx`**: `RUNNER_DRIVER=fake` (y `RUNNER_FAKE_ARTIFACTS=1` si quieres artefactos). No gasta tokens ni necesita KVM; el motor es simulado.

### Dejarlo como servicio

El runner no arranca solo. Con systemd de usuario:

```sh
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/code-mill-runner.service <<'EOF'
[Unit]
Description=Runner de code-mill
After=network-online.target

[Service]
WorkingDirectory=%h/code-mill
ExecStart=/usr/bin/pnpm runner
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now code-mill-runner
sudo loginctl enable-linger "$USER"     # que arranque sin que nadie inicie sesión
journalctl --user -u code-mill-runner -f
```

Por comprobar en la primera instalación: que el servicio, sin sesión de escritorio abierta, llega a las credenciales de `sbx` cuando están en el llavero. Si no llega, guarda las credenciales en una sesión sin llavero (quedan en el archivo) o arranca el runner dentro de la sesión.

## Paso 8. Verificar

1. Inicia sesión en el panel con `ADMIN_EMAIL` y `ADMIN_PASSWORD`.
2. Crea un proyecto (o usa el que cargó `seeds/`) con su repo y su lista de red.
3. Lanza una ejecución de un agente desde el panel y mira el log en vivo hasta que termine.
4. `sbx ls`: no debe quedar ningún sandbox `cm-`.
5. Cancela una ejecución **mientras el sandbox se prepara** y reinicia `app` a mitad de otra (`docker compose restart app`): las dos deben cerrarse bien.
6. Slack: sigue [alta de un agente](alta-de-agente.md). Los tokens son secretos del proyecto; se cargan en el panel.
7. Reinicia el equipo y comprueba que `app`, `db` y el runner vuelven solos.

El recorrido completo está en la sección «Verificación» de [`../arquitectura.md`](../arquitectura.md).

## Sin KVM

El plano de control queda montado y el panel funciona. Para ejecutar:

| Opción | Qué implica |
|---|---|
| Runner en otra máquina con virtualización (el Mac de hoy) | El runner solo hace conexiones salientes hacia `CODE_MILL_URL`. Como `app` solo escucha en `127.0.0.1`, se llega con un túnel SSH desde la máquina del runner (`ssh -N -L 3100:127.0.0.1:3100 <usuario>@<ubuntu>`) y `CODE_MILL_URL=http://127.0.0.1:3100`. Sirve también para la grabación |
| `RUNNER_DRIVER=fake` en el Ubuntu | Solo para recorrer el panel y los flujos: nada se ejecuta de verdad |
| Cambiar a un equipo con virtualización anidada o bare metal | Decisión de infraestructura (fase 11) |
| Driver `docker` (contenedor normal) | **No está implementado**; aislamiento más débil (fase 11) |

## Traer los datos del Mac (opcional)

Una instalación nueva empieza vacía. Para llevar la base del Mac:

1. En el Mac: `docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > code-mill.dump`.
2. En el Ubuntu, con la **misma `SECRETS_MASTER_KEY`** del Mac en `.env` (con otra, `app` no arranca): levanta solo la base (`pnpm db:up`), restaura (`docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < code-mill.dump`) y después `docker compose up -d --build`.
3. Los artefactos de las ejecuciones están en el volumen `app-data` y no van en el volcado. Los tokens de los runners sí: crea uno nuevo para el runner del Ubuntu.

El volcado lleva los secretos cifrados y los hashes de las contraseñas: trátalo como un secreto y bórralo al terminar.

## Operación

| Para | Comando |
|---|---|
| Actualizar a una versión nueva | `git pull && pnpm install && docker compose up -d --build && systemctl --user restart code-mill-runner` |
| Logs de `app` | `pnpm docker:logs` |
| Logs del runner | `journalctl --user -u code-mill-runner -f` |
| Copia de la base | El `pg_dump` de arriba, a un sitio fuera del equipo |
| Parar todo | `systemctl --user stop code-mill-runner && docker compose down` (con `-v` borra la base) |

## Notas de la primera instalación

_Pendiente: anotar aquí la versión de Ubuntu, si hubo KVM, la versión de `sbx` y lo que no salió como dice la guía._

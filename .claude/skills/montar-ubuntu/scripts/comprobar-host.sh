#!/usr/bin/env bash
# Comprueba si este Ubuntu puede correr code-mill. Solo lee: no instala ni cambia nada,
# y de los archivos .env solo mira qué variables tienen valor, nunca el valor.
# Uso: desde la raíz del repo, .claude/skills/montar-ubuntu/scripts/comprobar-host.sh
set -u

ok() { printf 'OK     %s\n' "$1"; }
falta() { printf 'FALTA  %s\n' "$1"; }
aviso() { printf 'AVISO  %s\n' "$1"; }
tiene() { command -v "$1" >/dev/null 2>&1; }

echo '== Equipo =='
if [ "$(uname -s)" != Linux ]; then
  falta "esto no es Linux ($(uname -s)): la skill es para el Ubuntu de destino"
  exit 1
fi
. /etc/os-release 2>/dev/null || true
if [ "${ID:-}" = ubuntu ] && [ "${VERSION_ID%%.*}" -ge 24 ] 2>/dev/null; then
  ok "Ubuntu ${VERSION_ID}"
else
  falta "se esperaba Ubuntu 24.04 o superior; hay ${PRETTY_NAME:-desconocido}"
fi
case "$(uname -m)" in
  x86_64 | aarch64) ok "arquitectura $(uname -m)" ;;
  *) falta "arquitectura $(uname -m) no soportada por sbx" ;;
esac
awk '/MemAvailable/ { printf "       memoria disponible: %.1f GB\n", $2 / 1048576 }' /proc/meminfo
df -h --output=avail . 2>/dev/null | awk 'NR == 2 { print "       disco libre aquí: " $1 }'

echo '== KVM (sandboxes reales) =='
KVM=0
if [ -e /dev/kvm ] && lsmod 2>/dev/null | grep -q '^kvm'; then
  KVM=1
  ok '/dev/kvm existe y el módulo está cargado'
  if id -nG | tr ' ' '\n' | grep -qx kvm; then
    ok 'el usuario está en el grupo kvm'
  else
    falta 'usuario fuera del grupo kvm: sudo usermod -aG kvm "$USER" y volver a entrar'
  fi
else
  falta 'sin KVM: el runner no puede usar sbx aquí (ver «Sin KVM» en la guía)'
fi

echo '== Herramientas =='
for programa in git curl openssl; do
  if tiene "$programa"; then ok "$programa"; else falta "$programa"; fi
done
if tiene docker; then
  if docker info >/dev/null 2>&1; then
    ok "docker ($(docker version --format '{{.Server.Version}}' 2>/dev/null))"
  else
    falta 'docker instalado, pero este usuario no llega al servicio (grupo docker, volver a entrar)'
  fi
  if docker compose version >/dev/null 2>&1; then ok 'docker compose'; else falta 'docker compose'; fi
else
  falta 'docker'
fi
if tiene node; then
  case "$(node --version)" in
    v22.*) ok "node $(node --version)" ;;
    *) falta "node $(node --version): el repo exige la 22" ;;
  esac
else
  falta 'node 22'
fi
if tiene pnpm; then ok 'pnpm (por Corepack)'; else falta 'pnpm: sudo corepack enable'; fi

echo '== sbx =='
if tiene sbx; then
  ok "sbx instalado ($(sbx version 2>/dev/null | head -n 1))"
  # Misma pregunta que hace el runner al arrancar: un host que nadie permite.
  permitido=$(sbx --no-input policy check network --json code-mill-policy-probe.invalid 2>/dev/null |
    grep -o '"allowed":[a-z]*' | head -n 1)
  case "$permitido" in
    '"allowed":false') ok 'política de red base: denegar todo' ;;
    '"allowed":true') falta 'la política de red base no es denegar todo: sbx policy init deny-all' ;;
    *) aviso 'no se pudo leer la política de red (¿falta sbx login o sbx policy init deny-all?)' ;;
  esac
  # Solo los nombres de los servicios: la salida de `sbx secret` puede traer parte del valor.
  servicios=$(sbx secret ls 2>/dev/null | grep -ow -e anthropic -e openai | sort -u | tr '\n' ' ')
  for servicio in anthropic openai; do
    case " $servicios " in
      *" $servicio "*) ok "credencial de $servicio" ;;
      *) falta "credencial de $servicio: falta el login (guía, paso 6)" ;;
    esac
  done
elif [ "$KVM" = 1 ]; then
  falta 'sbx: curl -fsSL https://get.docker.com | sudo SBX=1 sh'
else
  aviso 'sbx no está instalado (sin KVM no hace falta)'
fi

echo '== Repo =='
if [ ! -f docker-compose.yml ] || [ ! -f .env.example ]; then
  falta 'corre esto desde la raíz del repo de code-mill'
  exit 1
fi
con_valor() { grep -Eq "^$2=.+" "$1" 2>/dev/null; }
if [ -f .env ]; then
  for variable in POSTGRES_PASSWORD ADMIN_EMAIL ADMIN_PASSWORD SECRETS_MASTER_KEY; do
    if con_valor .env "$variable"; then ok ".env: $variable"; else falta ".env: $variable sin valor"; fi
  done
  [ "$(stat -c %a .env)" = 600 ] || aviso '.env no está en 0600: chmod 600 .env'
else
  falta '.env (paso 4 de la guía)'
fi
if [ -d node_modules ]; then ok 'dependencias instaladas'; else falta 'pnpm install'; fi
if curl -fsS -m 5 http://127.0.0.1:3100/health >/dev/null 2>&1; then
  ok 'el plano de control responde en /health'
else
  aviso 'el plano de control no responde en 127.0.0.1:3100 (¿docker compose up -d --build?)'
fi
if [ -f .env.runner ]; then
  if con_valor .env.runner RUNNER_TOKEN; then ok '.env.runner: RUNNER_TOKEN'; else falta '.env.runner: RUNNER_TOKEN sin valor'; fi
  driver=$(grep -E '^RUNNER_DRIVER=' .env.runner | cut -d= -f2)
  echo "       driver del runner: ${driver:-sbx}"
  [ "${driver:-sbx}" = sbx ] && [ "$KVM" = 0 ] && falta 'RUNNER_DRIVER=sbx sin KVM: no va a arrancar'
else
  aviso '.env.runner no existe todavía (paso 7 de la guía)'
fi
if systemctl --user is-active --quiet code-mill-runner 2>/dev/null; then
  ok 'servicio code-mill-runner activo'
else
  aviso 'el servicio code-mill-runner no está activo'
fi

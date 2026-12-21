#!/usr/bin/env bash
# Crea .env a partir de .env.example con los valores obligatorios generados.
# No muestra ningún valor y no pisa un .env que ya exista.
# Uso: desde la raíz del repo, .claude/skills/montar-ubuntu/scripts/preparar-env.sh <correo del administrador>
set -euo pipefail

correo=${1:-}
if ! printf '%s' "$correo" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'; then
  echo 'uso: preparar-env.sh <correo del administrador>' >&2
  exit 2
fi
[ -f .env.example ] || { echo 'corre esto desde la raíz del repo' >&2; exit 1; }
[ ! -e .env ] || { echo '.env ya existe: no se toca' >&2; exit 1; }

clave_db=$(openssl rand -hex 24)
clave_admin=$(openssl rand -base64 18)
clave_maestra=$(openssl rand -base64 32)

umask 077
while IFS= read -r linea || [ -n "$linea" ]; do
  case "$linea" in
    POSTGRES_PASSWORD=*) printf 'POSTGRES_PASSWORD=%s\n' "$clave_db" ;;
    DATABASE_URL=*) printf 'DATABASE_URL=postgres://codemill:%s@localhost:5433/codemill\n' "$clave_db" ;;
    ADMIN_EMAIL=*) printf 'ADMIN_EMAIL=%s\n' "$correo" ;;
    ADMIN_PASSWORD=*) printf 'ADMIN_PASSWORD=%s\n' "$clave_admin" ;;
    SECRETS_MASTER_KEY=*) printf 'SECRETS_MASTER_KEY=%s\n' "$clave_maestra" ;;
    *) printf '%s\n' "$linea" ;;
  esac
done <.env.example >.env

echo '.env creado (0600) con contraseñas y clave maestra generadas.'
echo 'Para ver la contraseña del administrador, en tu terminal: grep ^ADMIN_PASSWORD= .env'
echo 'Guarda SECRETS_MASTER_KEY fuera de este equipo: sin ella los secretos no se recuperan.'

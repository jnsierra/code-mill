#!/bin/sh
# Instala Node dentro del sandbox, en la carpeta de usuario, y lo deja en el PATH.
# La imagen del sandbox no trae Node. Necesita `nodejs.org` en la lista de red del proyecto.
#
# Uso: instalar-node.sh [versión mayor]      (por defecto 22)
set -eu

MAJOR="${1:-22}"
case "$MAJOR" in
  '' | *[!0-9]*)
    echo "uso: instalar-node.sh [versión mayor], por ejemplo: instalar-node.sh 22" >&2
    exit 2
    ;;
esac

DEST="$HOME/.local/node"
PERSISTENT=/etc/sandbox-persistent.sh

if [ -x "$DEST/bin/node" ]; then
  PATH="$HOME/.local/bin:$DEST/bin:$PATH"
fi
if command -v node >/dev/null 2>&1; then
  ACTUAL=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$ACTUAL" -ge "$MAJOR" ]; then
    echo "Node $(node -v) ya está instalado en $(command -v node)"
    exit 0
  fi
fi

case "$(uname -m)" in
  aarch64 | arm64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *)
    echo "arquitectura no soportada: $(uname -m)" >&2
    exit 1
    ;;
esac

BASE="https://nodejs.org/dist/latest-v${MAJOR}.x"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

if ! curl -fsSL --retry 2 -o "$TMP/SHASUMS256.txt" "$BASE/SHASUMS256.txt"; then
  echo "No se pudo descargar de nodejs.org. Si la respuesta fue 403, falta nodejs.org en la" >&2
  echo "lista de red del proyecto: eso lo cambia un administrador en el panel, no el agente." >&2
  exit 1
fi
FILE=$(grep "linux-${ARCH}\.tar\.gz\$" "$TMP/SHASUMS256.txt" | awk '{print $2}' | head -n 1)
if [ -z "$FILE" ]; then
  echo "nodejs.org no publica Node ${MAJOR} para linux-${ARCH}" >&2
  exit 1
fi
curl -fsSL --retry 2 -o "$TMP/$FILE" "$BASE/$FILE"
# La suma viene del mismo sitio que el archivo: detecta una descarga rota, no un sitio falso.
(cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c - >/dev/null)

rm -rf "$DEST"
mkdir -p "$DEST"
tar -xzf "$TMP/$FILE" -C "$DEST" --strip-components=1

# `~/.local/bin` ya está en el PATH del sandbox: con los enlaces ahí, el motor y sus subagentes
# encuentran `node` en la sesión que ya está abierta, sin exportar nada.
BIN="$HOME/.local/bin"
mkdir -p "$BIN"
for tool in node npm npx corepack; do
  ln -sf "$DEST/bin/$tool" "$BIN/$tool"
done
# Deja también `yarn` y `pnpm` como comandos. Corepack baja la versión que fije el proyecto la
# primera vez que se usan, salvo que el repo ya la traiga (`yarnPath`).
PATH="$BIN:$DEST/bin:$PATH" corepack enable --install-directory "$BIN" >/dev/null 2>&1 || true

# Para las sesiones de bash que se abran después, por si `~/.local/bin` no estuviera en su PATH.
LINE="export PATH=\"$BIN:\$PATH\""
if [ -w "$PERSISTENT" ]; then
  grep -qxF "$LINE" "$PERSISTENT" || echo "$LINE" >>"$PERSISTENT"
fi

echo "Node $("$DEST/bin/node" -v) instalado en $DEST, con enlaces en $BIN"

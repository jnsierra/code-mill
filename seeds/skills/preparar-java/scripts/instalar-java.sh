#!/bin/sh
# Instala un JDK (Amazon Corretto) y Maven dentro del sandbox, en la carpeta de usuario, y los
# deja en el PATH. La imagen del sandbox no trae Java ni Maven. Necesita `corretto.aws` y
# `archive.apache.org` en la lista de red del proyecto (y `repo.maven.apache.org` para compilar).
#
# Uso: instalar-java.sh [versión mayor del JDK] [versión de Maven]   (por defecto 25 y 3.9.9)
set -eu

MAJOR="${1:-25}"
MAVEN="${2:-3.9.9}"
case "$MAJOR" in
  '' | *[!0-9]*)
    echo "uso: instalar-java.sh [versión mayor del JDK] [versión de Maven]" >&2
    exit 2
    ;;
esac
case "$MAVEN" in
  '' | *[!0-9.]*)
    echo "versión de Maven inválida: usa algo como 3.9.9" >&2
    exit 2
    ;;
esac

JDK="$HOME/.local/jdk"
MVN="$HOME/.local/maven"
BIN="$HOME/.local/bin"
PERSISTENT=/etc/sandbox-persistent.sh

case "$(uname -m)" in
  aarch64 | arm64) ARCH=aarch64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *)
    echo "arquitectura no soportada: $(uname -m)" >&2
    exit 1
    ;;
esac

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$BIN"

sin_red() {
  echo "No se pudo descargar de $1. Si la respuesta fue 403, falta $1 en la lista de red del" >&2
  echo "proyecto: eso lo cambia un administrador en el panel, no el agente." >&2
  exit 1
}

instalado=""
if [ -x "$JDK/bin/java" ]; then
  instalado=$("$JDK/bin/java" -XshowSettings:properties -version 2>&1 |
    sed -n 's/^ *java\.specification\.version = //p')
fi
if [ "$instalado" != "$MAJOR" ]; then
  FILE="amazon-corretto-${MAJOR}-${ARCH}-linux-jdk.tar.gz"
  curl -fsSL --retry 2 -o "$TMP/jdk.tar.gz" "https://corretto.aws/downloads/latest/$FILE" ||
    sin_red corretto.aws
  # La suma viene del mismo sitio que el archivo: detecta una descarga rota, no un sitio falso.
  SUM=$(curl -fsSL --retry 2 "https://corretto.aws/downloads/latest_sha256/$FILE") ||
    sin_red corretto.aws
  echo "$SUM  $TMP/jdk.tar.gz" | sha256sum -c - >/dev/null
  rm -rf "$JDK"
  mkdir -p "$JDK"
  tar -xzf "$TMP/jdk.tar.gz" -C "$JDK" --strip-components=1
fi

if [ ! -x "$MVN/bin/mvn" ] || ! "$MVN/bin/mvn" -v 2>/dev/null | grep -q "Apache Maven $MAVEN"; then
  SERIE=${MAVEN%%.*}
  BASE="https://archive.apache.org/dist/maven/maven-${SERIE}/${MAVEN}/binaries"
  FILE="apache-maven-${MAVEN}-bin.tar.gz"
  curl -fsSL --retry 2 -o "$TMP/maven.tar.gz" "$BASE/$FILE" || sin_red archive.apache.org
  SUM=$(curl -fsSL --retry 2 "$BASE/$FILE.sha512" | awk '{print $1}') || sin_red archive.apache.org
  echo "$SUM  $TMP/maven.tar.gz" | sha512sum -c - >/dev/null
  rm -rf "$MVN"
  mkdir -p "$MVN"
  tar -xzf "$TMP/maven.tar.gz" -C "$MVN" --strip-components=1
fi

# `~/.local/bin` ya está en el PATH del sandbox: con los enlaces ahí, el motor y sus subagentes
# encuentran `java` y `mvn` en la sesión que ya está abierta.
for tool in java javac jar; do
  ln -sf "$JDK/bin/$tool" "$BIN/$tool"
done
# `mvn` y `mvn25` fijan JAVA_HOME ellos mismos: no dependen de lo que exporte quien los llama.
for name in mvn mvn25; do
  cat >"$BIN/$name" <<WRAPPER
#!/bin/sh
JAVA_HOME="$JDK" exec "$MVN/bin/mvn" "\$@"
WRAPPER
  chmod +x "$BIN/$name"
done

# Para las sesiones de bash que se abran después.
if [ -w "$PERSISTENT" ]; then
  for LINE in "export JAVA_HOME=\"$JDK\"" "export PATH=\"$BIN:\$PATH\""; do
    grep -qxF "$LINE" "$PERSISTENT" || echo "$LINE" >>"$PERSISTENT"
  done
fi

# Hay proyectos que escriben sus comandos para macOS: JAVA_HOME=$(/usr/libexec/java_home -v 25).
# Con este sustituto esos comandos funcionan tal cual. Si no se puede crear, no pasa nada.
if [ ! -e /usr/libexec/java_home ] && command -v sudo >/dev/null 2>&1; then
  printf '#!/bin/sh\necho "%s"\n' "$JDK" >"$TMP/java_home"
  sudo -n mkdir -p /usr/libexec 2>/dev/null &&
    sudo -n install -m 755 "$TMP/java_home" /usr/libexec/java_home 2>/dev/null || true
fi

echo "$("$JDK/bin/java" -version 2>&1 | head -n 1) en $JDK"
echo "$("$BIN/mvn" -v 2>/dev/null | head -n 1) en $MVN"
echo "Comandos listos: java, javac, mvn y mvn25 (con JAVA_HOME=$JDK)"

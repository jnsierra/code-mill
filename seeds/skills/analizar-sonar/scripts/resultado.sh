#!/bin/sh
# Lee de SonarQube el resultado del último análisis de un proyecto y lo compara con el de antes del
# cambio. Uso:
#   resultado.sh <url de SonarQube> <key del proyecto> <carpeta analizada> <ref base> [antes.json]
#     carpeta analizada  la del pom raíz o la de la app, relativa a la raíz del repo (services, apps/web…)
#     ref base           el branch del que nace el trabajo (origin/<base>): contra él se miden los archivos del cambio
#     antes.json         la instantánea del análisis del branch base (la deja el paso sonar-base; ver SKILL.md)
# Deja en ${SONAR_DIR:-$HOME/sonar}: despues.json (la instantánea de ahora), cambio.txt y comparacion.json.
# Solo lee SonarQube. Termina con:
#   0  nada que corregir en el cambio (el gate puede fallar por código ajeno: lo dice)
#   1  hay algo que corregir
#   2  no se pudo consultar, o el último análisis del servidor no es el de este commit
set -eu
. "$(dirname "$0")/comun.sh"
AQUI=$(cd "$(dirname "$0")" && pwd)

URL=${1:-}
KEY=${2:-}
CARPETA=${3:-}
BASE=${4:-}
ANTES=${5:-}
[ -n "$CARPETA" ] && [ -n "$BASE" ] || fallo "uso: resultado.sh <url> <key> <carpeta analizada> <ref base> [antes.json]"
comprobar_entrada "$URL" "$KEY"
command -v python3 >/dev/null 2>&1 || fallo "no hay python3."
[ -z "$ANTES" ] || [ -f "$ANTES" ] || fallo "no existe la instantánea de antes: $ANTES"
CARPETA=${CARPETA%/}
RAIZ=$(git rev-parse --show-toplevel)
git -C "$RAIZ" rev-parse --verify --quiet "$BASE^{commit}" >/dev/null ||
  fallo "el ref base '$BASE' no existe. Mira los que hay con: git branch -r"
DESDE=$(git -C "$RAIZ" merge-base HEAD "$BASE") || fallo "HEAD y '$BASE' no tienen un ancestro común."

DIR=${SONAR_DIR:-$HOME/sonar}
mkdir -p "$DIR"

# Archivos del cambio: lo que el branch trae sobre su base, dentro de la carpeta analizada. El
# componente de un issue o de una medida es <key>:<ruta relativa a la carpeta analizada>.
git -C "$RAIZ" diff --name-only "$DESDE" HEAD -- "$CARPETA" | sed "s#^$CARPETA/##" >"$DIR/cambio.txt"

sh "$AQUI/foto.sh" "$URL" "$KEY" "$DIR/despues.json"

if [ -n "$ANTES" ]; then
  python3 "$AQUI/comparar.py" "$DIR/despues.json" "$DIR/cambio.txt" --antes "$ANTES" --salida "$DIR/comparacion.json"
else
  python3 "$AQUI/comparar.py" "$DIR/despues.json" "$DIR/cambio.txt" --salida "$DIR/comparacion.json"
fi
